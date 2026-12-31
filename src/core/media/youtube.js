import fs from "fs-extra";
import { tmpdir } from "node:os";
import { CommandError } from "../utils/errors.js";
import { OGG_MIME, toOgg } from "./audio.js";
import { yt } from "./yt.js";

const MAX_DURATION_SECONDS = 600;
const YOUTUBE_URL = /^(https?:\/\/)?((www|m|music)\.)?(youtube\.com|youtu\.be)\//i;

// WhatsApp only plays H.264 + AAC in mp4 and AAC in m4a. Left alone, tubepull picks
// the best stream, often AV1 or VP9, which it copies as it is or puts in an mkv
// file; WhatsApp shows those as unplayable. So the codec is pinned (and re-encoded
// only when a video has no H.264 stream), and the quality is capped to keep the
// file small.
const MEDIA_TYPES = {
  video: {
    options: {
      type: "video",
      container: "mp4",
      codecPreference: ["avc1"],
      allowTranscode: true,
      quality: "720p",
    },
    extension: ".mp4",
    payload: (path) => ({ video: { url: path }, mimetype: "video/mp4" }),
    failure: "Failed to download video.",
  },
  audio: {
    options: { type: "audio", audioFormat: "m4a" },
    extension: ".m4a",
    payload: (path) => ({ audio: { url: path }, mimetype: OGG_MIME }),
    failure: "Failed to download audio.",
  },
};

export const isYoutubeUrl = (value) => YOUTUBE_URL.test(value);

export async function sendYoutubeMedia({
  sock,
  chat,
  message,
  url,
  type,
  label,
  caption,
}) {
  const media = MEDIA_TYPES[type];
  let path;
  let sound;

  try {
    const info = await yt.getInfo(url);

    if (info.durationSec > MAX_DURATION_SECONDS) {
      throw new CommandError(
        `${label} duration exceeds ${MAX_DURATION_SECONDS / 60} minutes.`,
      );
    }

    await sock.sendMessage(
      chat,
      { image: { url: info.thumbnails[0].url }, caption: caption(info) },
      { quoted: message },
    );

    const download = await yt.download(info, {
      ...media.options,
      outputDir: tmpdir(),
      overwrite: true,
    });
    path = download.path;

    if (!path.endsWith(media.extension)) {
      throw new Error(`unexpected output file ${path}`);
    }

    if (type === "audio") sound = await toOgg(path);

    await sock.sendMessage(chat, media.payload(sound ?? path), { quoted: message });
  } catch (error) {
    if (error instanceof CommandError) throw error;
    throw new CommandError(media.failure, { cause: error });
  } finally {
    await Promise.all([path, sound].filter(Boolean).map((file) => fs.remove(file))).catch(() => {});
  }
}
