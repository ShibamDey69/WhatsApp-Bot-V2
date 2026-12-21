import { unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { CommandError } from "./errors.js";
import { yt } from "./yt.js";

const MAX_DURATION_SECONDS = 600;
const YOUTUBE_URL = /^(https?:\/\/)?(www\.)?(youtube\.com|youtu\.be)\//i;

const MEDIA_TYPES = {
  video: {
    options: { type: "video", videoFormat: "mp4" },
    payload: (path) => ({ video: { url: path } }),
    failure: "Failed to download video.",
  },
  audio: {
    options: { type: "audio", audioFormat: "opus" },
    payload: (path) => ({ audio: { url: path } }),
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

    await sock.sendMessage(chat, media.payload(path), { quoted: message });
  } catch (error) {
    if (error instanceof CommandError) throw error;
    throw new CommandError(media.failure, { cause: error });
  } finally {
    if (path) await unlink(path).catch(() => {});
  }
}
