import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
// @shibam/sticker-maker keeps the first 6 seconds of a video, so the sound
// is cut to the same length to stay in sync with the picture.
const CLIP_SECONDS = 6;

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

export async function buildSticker(buffer, { author }) {
  try {
    return await new Sticker(buffer, {
      pack: config.stickerPack,
      author: config.stickerAuthor || author || "",
      type: StickerTypes.DEFAULT,
    }).toBuffer();
  } catch (error) {
    throw new CommandError("Couldn't turn that into a sticker.", {
      cause: error,
    });
  }
}

// Pulls the audio track out of a video as Ogg Opus, the format WhatsApp plays
// for sound stickers (max 1 MB and 30 s; this stays far below both).
export async function extractSound(video) {
  const dir = await mkdtemp(join(tmpdir(), "sticker-sound-"));
  const input = join(dir, "input");
  const output = join(dir, "sound.ogg");

  try {
    await writeFile(input, video);
    await run(
      process.env.FFMPEG_PATH ?? "ffmpeg",
      /* prettier-ignore */ [
        "-y", "-loglevel", "error", "-i", input,
        "-map", "0:a:0", "-vn", "-t", String(CLIP_SECONDS),
        "-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", "32k", output,
      ],
    );
    return await readFile(output);
  } catch (error) {
    if (/matches no streams|does not contain any stream/i.test(error.stderr ?? "")) {
      throw new CommandError("This video has no sound, so it can't be a sound sticker.");
    }
    throw new CommandError("Couldn't extract the sound from that video.", {
      cause: error,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
