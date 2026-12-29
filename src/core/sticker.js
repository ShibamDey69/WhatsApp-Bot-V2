import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  downloadContentFromMessage,
  extractMessageContent,
  getContentType,
} from "baileys";
import Sticker, { StickerTypes } from "@shibam/sticker-maker";
import config from "../config.js";
import { CommandError } from "./errors.js";

const run = promisify(execFile);

const MEDIA_KINDS = {
  imageMessage: "image",
  videoMessage: "video",
  stickerMessage: "sticker",
};
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
// @shibam/sticker-maker keeps the first 6 seconds of a video. The sound is cut
// just under that, because Opus padding makes the file a few ms longer than asked.
const SOUND_SECONDS = 5.9;
const STICKER_QUALITY = 20;

// The media sent with the command, or else the media of the message it replies to.
export function findMedia(message) {
  const own = extractMessageContent(message.message);
  const ownType = getContentType(own);
  const quoted = extractMessageContent(own?.[ownType]?.contextInfo?.quotedMessage);
  const quotedType = getContentType(quoted);

  for (const [content, type] of [
    [own, ownType],
    [quoted, quotedType],
  ]) {
    if (MEDIA_KINDS[type]) return { kind: MEDIA_KINDS[type], media: content[type] };
  }
  return null;
}

export async function downloadMedia({ kind, media }) {
  if (Number(media.fileLength) > MAX_DOWNLOAD_BYTES) {
    throw new CommandError("That file is too big. The limit is 25 MB.");
  }

  try {
    const chunks = [];
    for await (const chunk of await downloadContentFromMessage(media, kind)) {
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } catch (error) {
    throw new CommandError(
      "Couldn't download that media. It may have expired, so send it again.",
      { cause: error },
    );
  }
}

// @shibam/sticker-maker names its temp files after Date.now(), so two
// conversions that start in the same millisecond overwrite each other's files.
// Conversions therefore run one at a time; sound extraction is not affected.
let conversions = Promise.resolve();
const oneAtATime = (task) => {
  const result = conversions.then(task);
  conversions = result.catch(() => {});
  return result;
};

export async function buildSticker(buffer, { author }) {
  try {
    return await oneAtATime(() =>
      new Sticker(buffer, {
        pack: config.stickerPack,
        author: config.stickerAuthor || author || "",
        type: StickerTypes.DEFAULT,
        quality: STICKER_QUALITY,
      }).toBuffer(),
    );
  } catch (error) {
    throw new CommandError("Couldn't turn that into a sticker.", {
      cause: error,
    });
  }
}

// Pulls the audio track out of a video as Ogg Opus, the format WhatsApp plays
// for sound stickers (max 1 MB and 30 s; this stays far below both).
//
// Phone videos usually have audio that starts a few ms late (e.g. 0.076 s).
// A plain encode copies that offset into the Ogg stream, which WhatsApp for
// Android refuses to play ("Couldn't play sticker sound"). aresample pads the
// gap with silence so the stream starts at exactly 0 and stays in sync. Returns
// the path of a uniquely named file, so parallel requests never share one.
// The caller deletes it with removeFile() once the sticker is sent.
export async function extractSound(video) {
  const id = randomUUID();
  const input = join(tmpdir(), `sticker-input-${id}`);
  const output = join(tmpdir(), `sticker-sound-${id}.ogg`);

  try {
    await writeFile(input, video);
    await run(
      process.env.FFMPEG_PATH ?? "ffmpeg",
      /* prettier-ignore */ [
        "-y", "-loglevel", "error", "-i", input,
        "-map", "0:a:0", "-vn", "-af", "aresample=async=1:first_pts=0",
        "-t", String(SOUND_SECONDS), "-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", "32k", output,
      ],
    );
    return output;
  } catch (error) {
    await removeFile(output);
    if (/matches no streams|does not contain any stream/i.test(error.stderr ?? "")) {
      throw new CommandError("This video has no sound, so it can't be a sound sticker.");
    }
    throw new CommandError("Couldn't extract the sound from that video.", {
      cause: error,
    });
  } finally {
    await removeFile(input);
  }
}

export const removeFile = (path) => rm(path, { force: true }).catch(() => {});
