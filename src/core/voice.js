import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { isJidGroup } from "baileys";
import ffmpeg from "ffmpeg-static";
import config from "../config.js";
import logger from "./logger.js";

const sessions = new Map();
const live = (s) => sessions.get(s.chat) === s;
let voip, calls, sock, worker;
let counter = 0;
let requestId = 0;
const pending = new Map();

const DIR = join(tmpdir(), "wa-bot-music");
const NONE = "Nothing is playing here.";
const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
const userPart = (jid) => String(jid).split(/[:@]/)[0];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (s, text) => sock.sendMessage(s.chat, { text }).catch(() => {});
const label = (t) => `${t.title} (${fmt(t.sec)})`;

const failAll = (error) => {
  for (const p of pending.values()) p.reject(error);
  pending.clear();
  worker = null;
};

const getWorker = () => {
  if (worker) return worker;
  worker = new Worker(new URL("./music-worker.js", import.meta.url));
  worker.unref();
  worker.on("message", ({ id, result, error }) => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    if (error) p.reject(new Error(error));
    else p.resolve(result);
  });
  worker.on("error", failAll);
  worker.on("exit", () => failAll(new Error("music worker exited")));
  return worker;
};

const rpc = (type, payload, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("aborted"));
    const w = getWorker();
    const id = ++requestId;
    const onAbort = () => {
      pending.delete(id);
      w.postMessage({ type: "abort", id });
      reject(new Error("aborted"));
    };
    const done = (fn) => (value) => {
      signal?.removeEventListener("abort", onAbort);
      fn(value);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    pending.set(id, { resolve: done(resolve), reject: done(reject) });
    w.postMessage({ type, id, ...payload });
  });

const notify = (s, t) => {
  if (t.told) return;
  t.told = true;
  say(s, `Couldn't download: ${t.title}`);
};

async function load(socket) {
  sock = socket;
  if (calls) return;
  if (ffmpeg) process.env.FFMPEG_PATH ??= ffmpeg;
  await rm(DIR, { recursive: true, force: true });
  await import("node-datachannel");
  voip = await import("baileys-voip");
  calls = voip.createCallManager(sock);
}

async function find(query) {
  const id = query.match(/(?:v=|youtu\.be\/|shorts\/)([\w-]{11})/)?.[1];
  const ok = (v) => v?.seconds > 0 && v.seconds <= config.maxTrackSec;
  const video = id
    ? await rpc("search", { arg: { videoId: id } })
    : (await rpc("search", { arg: query })).find(ok);
  if (!ok(video)) return null;
  return {
    n: ++counter,
    url: `https://youtu.be/${video.videoId}`,
    title: video.title,
    sec: video.seconds,
    ac: new AbortController(),
  };
}

const download = async (t) => {
  for (let i = 1; i <= 3 && !t.ac.signal.aborted; i++) {
    try {
      return await rpc(
        "download",
        { url: t.url, outputDir: join(DIR, String(t.n)) },
        t.ac.signal,
      );
    } catch (err) {
      if (t.ac.signal.aborted) return null;
      logger.warn({ err, try: i }, "download failed");
      await sleep(1000 * i);
    }
  }
  return null;
};

const prefetch = (s) => {
  const t = s.queue[0];
  if (!t || t.file) return;
  t.file = download(t);
  t.file.then((path) => {
    if (path || t.ac.signal.aborted || !live(s)) return;
    const i = s.queue.indexOf(t);
    if (i < 0) return;
    notify(s, t);
    s.queue.splice(i, 1);
    drop(t);
    prefetch(s);
  });
};

const drop = (t) => {
  clearTimeout(t.timer);
  t.ac.abort();
  Promise.resolve(t.file)
    .then(() =>
      rm(join(DIR, String(t.n)), {
        recursive: true,
        force: true,
        maxRetries: 8,
        retryDelay: 400,
      }),
    )
    .catch(() => {});
};

function watch(s) {
  const mine = new Set(
    [sock.user?.id, sock.user?.lid].filter(Boolean).map(userPart),
  );
  const listeners =
    s.call.kind === "group"
      ? Array.from(s.call.participants ?? [], (p) =>
          userPart(p?.jid ?? p),
        ).filter((u) => !mine.has(u)).length
      : 1;
  const idle = !listeners || !s.cur;
  if (idle && !s.timer) {
    s.timer = setTimeout(
      () =>
        end(
          s,
          "Left the call: nobody listening or nothing queued for 2 minutes.",
        ),
      config.idleMs,
    );
  } else if (!idle && s.timer) {
    clearTimeout(s.timer);
    s.timer = null;
  }
}

async function next(s, from) {
  if (!live(s) || s.cur !== from) return;
  if (from) drop(from);

  const t = (s.cur = s.queue.shift() ?? null);
  watch(s);
  if (!t) return say(s, "Queue finished. Add more with !play.");

  t.file ??= download(t);
  prefetch(s);
  const path = await t.file;
  if (!live(s) || s.cur !== t) return;
  if (!path) {
    notify(s, t);
    return next(s, t);
  }

  s.player.play(voip.createAudioResource(path));
  t.timer = setTimeout(() => next(s, t), (t.sec + 20) * 1000);
  say(s, `▶️ *${t.title}* (${fmt(t.sec)})\nRequested by ${t.by}`);
}

async function open(s) {
  try {
    const { CallStatus, AudioPlayerStatus, createAudioPlayer, entersState } =
      voip;
    s.call = isJidGroup(s.chat)
      ? await calls.placeGroupCall(s.chat)
      : await calls.place(s.chat);
    s.player = createAudioPlayer();

    s.call.on(
      "stateChange",
      (_, to) => to.status === CallStatus.Ended && end(s, "The call ended."),
    );
    s.call.on("error", (error) => end(s, "Call error.", error));
    for (const e of ["participantJoin", "participantLeave", "rosterUpdate"])
      s.call.on(e, () => watch(s));
    s.player.on(
      "stateChange",
      (_, to) => to.status === AudioPlayerStatus.Idle && next(s, s.cur),
    );
    s.player.on("error", () => next(s, s.cur));

    watch(s);
    await entersState(s.call, CallStatus.Active, 90000);
    s.call.subscribe(s.player);
    s.ready = true;
    await next(s, null);
  } catch (error) {
    end(s, "Couldn't start the call.", error);
  }
}

async function end(s, text, error) {
  if (!live(s)) return;
  sessions.delete(s.chat);
  clearTimeout(s.timer);
  if (error) logger.error({ err: error }, "voice call");
  for (const t of [s.cur, ...s.queue]) if (t) drop(t);
  try {
    s.player?.stop();
    await s.call?.hangup();
  } catch {}
  if (text) say(s, text);
}

export async function play(socket, chat, query, by) {
  let s = sessions.get(chat);
  if (!s && sessions.size >= config.maxCalls)
    return `All ${config.maxCalls} call slots are in use right now. Try again when one ends.`;
  if (s && s.queue.length >= config.maxQueue)
    return `Queue is full (${config.maxQueue}).`;
  if (!s)
    sessions.set(chat, (s = { chat, queue: [], cur: null, ready: false }));

  const fresh = !s.opening && !s.call;
  if (fresh) s.opening = true;

  const fail = (text) => {
    if (fresh) s.queue.length ? open(s) : live(s) && sessions.delete(chat);
    return text;
  };

  try {
    await load(socket);
  } catch (error) {
    logger.error({ err: error }, "voice engine failed to load");
    return fail(
      "Voice engine isn't available. Check the install (baileys-voip, node-datachannel).",
    );
  }

  let t;
  try {
    t = await find(query);
  } catch (error) {
    logger.error({ err: error }, "search failed");
    return fail("Search failed.");
  }
  if (!t) return fail(`No result under ${fmt(config.maxTrackSec)} minutes.`);

  t.by = by;
  s.queue.push(t);

  if (fresh) {
    t.file = download(t);
    if (!(await t.file)) {
      s.queue.splice(s.queue.indexOf(t), 1);
      drop(t);
      return fail(`Couldn't download: ${t.title}`);
    }
    open(s);
    return `Calling this ${isJidGroup(chat) ? "group" : "chat"}. Join the call to listen.\n${label(t)}`;
  }
  if (s.ready && !s.cur) next(s, null);
  else prefetch(s);
  return `➕ #${s.queue.length} ${label(t)}`;
}

export function skip(chat) {
  const s = sessions.get(chat);
  const t = s?.cur;
  if (!t) return NONE;
  s.player?.stop();
  setTimeout(() => next(s, t), 1500);
  return `⏭️ Skipped *${t.title}*`;
}

export function stop(chat) {
  const s = sessions.get(chat);
  if (!s) return NONE;
  end(s, "⏹️ Stopped. Left the call.");
  return null;
}

export function queue(chat) {
  const s = sessions.get(chat);
  if (!s) return NONE;
  const lines = s.queue.slice(0, 10).map((t, i) => `${i + 1}. ${label(t)}`);
  if (s.queue.length > 10) lines.push(`…and ${s.queue.length - 10} more`);
  return [
    s.cur ? `▶️ *${s.cur.title}* (${fmt(s.cur.sec)})` : "Nothing playing yet.",
    ...lines,
  ].join("\n");
}

export const shutdown = () =>
  Promise.all([...sessions.values()].map((s) => end(s)));
