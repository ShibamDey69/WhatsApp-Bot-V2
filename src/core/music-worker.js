import { parentPort } from "node:worker_threads";
import yts from "yt-search";
import { yt } from "./yt.js";

const pick = (v) =>
  v && { videoId: v.videoId, title: v.title, seconds: v.seconds };

const pickListed = (v) => ({
  videoId: v.videoId,
  title: v.title,
  seconds: Number(v.seconds ?? v.duration?.seconds) || 0,
});

const jobs = new Map();

const handlers = {
  async search({ arg }) {
    const r = await yts(arg);
    return typeof arg === "string" ? r.videos.map(pick) : pick(r);
  },

  async playlist({ listId }) {
  const r = await yt.getPlaylist(
    `https://www.youtube.com/playlist?list=${listId}`,
  );
  return {
    title: r.title,
    videos: r.entries.map((e) => ({
      videoId: e.id,
      title: e.title,
      seconds: Number(e.durationSec) || 0,
    })),
  };
 },


  async download({ id, url, outputDir }) {
    const ac = new AbortController();
    jobs.set(id, ac);
    try {
      const r = await yt.download(url, {
        type: "audio",
        audioFormat: "opus",
        outputDir,
        filename: "a",
        overwrite: true,
        embedMetadata: false,
        embedThumbnail: false,
        signal: ac.signal,
      });
      return r.path;
    } finally {
      jobs.delete(id);
    }
  },
};

parentPort.on("message", async (msg) => {
  if (msg.type === "abort") return jobs.get(msg.id)?.abort();
  try {
    parentPort.postMessage({ id: msg.id, result: await handlers[msg.type](msg) });
  } catch (e) {
    parentPort.postMessage({ id: msg.id, error: String(e?.message ?? e) });
  }
});
