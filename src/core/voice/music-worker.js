import { parentPort } from "node:worker_threads";
import yts from "yt-search";
import { yt } from "../media/yt.js";

const downloads = new Map();

const summarize = (video) =>
  video && {
    videoId: video.videoId,
    title: video.title,
    seconds: video.seconds,
  };

const handlers = {
  async search({ arg }) {
    const result = await yts(arg);
    return typeof arg === "string"
      ? result.videos.map(summarize)
      : summarize(result);
  },

  async playlist({ listId }) {
    const playlist = await yt.getPlaylist(
      `https://www.youtube.com/playlist?list=${listId}`,
    );

    return {
      title: playlist.title,
      videos: playlist.entries.map((entry) => ({
        videoId: entry.id,
        title: entry.title,
        seconds: Number(entry.durationSec) || 0,
      })),
    };
  },

  async download({ id, url, outputDir }) {
    const controller = new AbortController();
    downloads.set(id, controller);

    try {
      const result = await yt.download(url, {
        type: "audio",
        audioFormat: "mp3",
        outputDir,
        filename: "a",
        overwrite: true,
        embedMetadata: false,
        embedThumbnail: false,
        signal: controller.signal,
      });
      return result.path;
    } finally {
      downloads.delete(id);
    }
  },
};

parentPort.on("message", async (message) => {
  if (message.type === "abort") {
    downloads.get(message.id)?.abort();
    return;
  }

  try {
    const result = await handlers[message.type](message);
    parentPort.postMessage({ id: message.id, result });
  } catch (error) {
    parentPort.postMessage({
      id: message.id,
      error: String(error?.message ?? error),
    });
  }
});
