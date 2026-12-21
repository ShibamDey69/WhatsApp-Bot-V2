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
const label = (t) => (t.sec ? `${t.title} (${fmt(t.sec)})` : t.title);
const reason = (t) =>
  t.long ? `Skipped (too long): ${t.title}` : `Couldn't download: ${t.title}`;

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
  say(s, reason(t));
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

const track = (v) => ({
  n: ++counter,
  id: v.videoId,
  url: `https://youtu.be/${v.videoId}`,
  title: v.title,
  sec: v.seconds,
  ac: new AbortController(),
});


// Fallback timer that moves on if the player never reports Idle.
const arm = (s, t, ms) => {
  clearTimeout(t.timer);
  t.deadline = Date.now() + ms;
  t.timer = setTimeout(() => next(s, t), ms);
};

async function find(query) {
  const fits = (sec) => sec > 0 && sec <= config.maxTrackSec;
  const videoId = query.match(/(?:v=|youtu\.be\/|shorts\/)([\w-]{11})/)?.[1];
  const listId = query.match(/[?&]list=([\w-]+)/)?.[1];

  if (listId && !videoId) {
    const pl = await rpc("playlist", { listId });
    const videos = pl.videos.filter(
      (v) => v.videoId && (!v.seconds || fits(v.seconds)),
    );
    return { list: videos.map(track), name: pl.title };
  }

  const video = videoId
    ? await rpc("search", { arg: { videoId } })
    : (await rpc("search", { arg: query })).find((v) => fits(v.seconds));
  return { list: video && fits(video.seconds) ? [track(video)] : [] };
}

const download = async (t) => {
  if (!t.sec) {
    try {
      const v = await rpc("search", { arg: { videoId: t.id } }, t.ac.signal);
      t.sec = v?.seconds ?? 0;
    } catch {
      return null;
    }
    if (t.sec > config.maxTrackSec) t.long = true;
    if (!t.sec || t.long) return null;
  }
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
  s.paused = false;

  // Track loop replays the same downloaded file. A manual skip always moves on.
  const replay = Boolean(from?.played && !from.skipped && s.loop === "track");
  let t;
  if (replay) {
    clearTimeout(from.timer);
    t = from;
  } else {
    if (from) {
      // Queue loop: put a fresh copy at the back. Tracks that never played
      // (failed downloads) are not re-queued, so they cannot loop forever.
      if (from.played && s.loop === "queue") {
        // Keep the file and requeue the same track, so it isn't downloaded again.
        clearTimeout(from.timer);
        from.timer = undefined;
        from.played = false;
        from.skipped = false;
        s.queue.push(from);
      } else {
        drop(from);
      }
     }
    t = s.queue.shift() ?? null;
  }

  s.cur = t;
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
  arm(s, t, (t.sec + 20) * 1000);
  t.played = true;
  if (!replay) say(s, `▶️ *${t.title}* (${fmt(t.sec)})\nRequested by ${t.by}`);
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
    sessions.set(
      chat,
      (s = { chat, queue: [], cur: null, ready: false, loop: "off", paused: false }),
    );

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

  let found;
  try {
    found = await find(query);
  } catch (error) {
    logger.error({ err: error }, "search failed");
    return fail("Search failed.");
  }
  const { list, name } = found;
  if (!list.length)
    return fail(
      name
        ? "That playlist is empty, private or has no usable tracks."
        : `No result under ${fmt(config.maxTrackSec)} minutes.`,
    );

  const added = list.slice(0, Math.max(0, config.maxQueue - s.queue.length));
  const cut = list.length - added.length;
  for (const t of added) {
    t.by = by;
    s.queue.push(t);
  }
  const start = s.queue.length - added.length + 1;

  if (fresh) {
    let first = null;
    while (s.queue.length && !first) {
      const t = s.queue[0];
      t.file ??= download(t);
      if (await t.file) {
        first = t;
        break;
      }
      s.queue.shift();
      drop(t);
      if (!s.queue.length) return fail(reason(t));
      notify(s, t);
    }
    if (!first) return fail(reason(added[0]));
    open(s);
    const more = s.queue.length - 1;
    return [
      `Calling this ${isJidGroup(chat) ? "group" : "chat"}. Join the call to listen.`,
      label(first),
      name && more > 0 ? `+${more} more from *${name}*` : null,
      cut > 0 ? `(${cut} not added, queue limit)` : null,
    ]
      .filter(Boolean)
      .join("\n");
  }

  if (s.ready && !s.cur) next(s, null);
  else prefetch(s);

  if (!name) return `➕ #${s.queue.length} ${label(added[0])}`;
  return `➕ ${added.length} tracks from *${name}* (#${start}–#${s.queue.length})${cut > 0 ? `, ${cut} not added (queue limit)` : ""}`;
}

export function skip(chat) {
  const s = sessions.get(chat);
  const t = s?.cur;
  if (!t) return NONE;
  t.skipped = true; // skip always advances, even when looping one track
  s.player?.stop();
  setTimeout(() => next(s, t), 1500);
  return `⏭️ Skipped *${t.title}*`;
}

export function pause(chat) {
  const s = sessions.get(chat);
  const t = s?.cur;
  if (!t) return NONE;
  if (s.paused) return "Already paused.";
  if (typeof s.player?.pause !== "function")
    return "Pause isn't supported by this voice engine.";
  s.player.pause();
  s.paused = true;
  // Stop the fallback timer so the track isn't skipped while paused.
  clearTimeout(t.timer);
  t.left = Math.max(0, (t.deadline ?? Date.now()) - Date.now());
  return `⏸️ Paused *${t.title}*`;
}

export function resume(chat) {
  const s = sessions.get(chat);
  const t = s?.cur;
  if (!t) return NONE;
  if (!s.paused) return "Not paused.";
  if (typeof s.player?.unpause !== "function")
    return "Resume isn't supported by this voice engine.";
  s.player.unpause();
  s.paused = false;
  arm(s, t, t.left ?? (t.sec + 20) * 1000);
  return `▶️ Resumed *${t.title}*`;
}

const LOOPS = {
  off: "off",
  none: "off",
  track: "track",
  song: "track",
  one: "track",
  queue: "queue",
  all: "queue",
};

export function loop(chat, arg) {
  const s = sessions.get(chat);
  if (!s) return NONE;
  const order = ["off", "track", "queue"];
  const mode = arg
    ? LOOPS[String(arg).toLowerCase()]
    : order[(order.indexOf(s.loop ?? "off") + 1) % order.length];
  if (!mode) return "Use: !loop [off|track|queue]";
  s.loop = mode;
  return {
    off: "➡️ Loop off.",
    track: "🔂 Looping the current track.",
    queue: "🔁 Looping the whole queue.",
  }[mode];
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
  const flags = [
    s.paused ? "⏸️ paused" : null,
    s.loop === "track" ? "🔂 loop: track" : null,
    s.loop === "queue" ? "🔁 loop: queue" : null,
  ].filter(Boolean);
  return [
    s.cur ? `▶️ *${s.cur.title}* (${fmt(s.cur.sec)})` : "Nothing playing yet.",
    flags.length ? flags.join(" · ") : null,
    ...lines,
  ]
    .filter(Boolean)
    .join("\n");
}

export const shutdown = () =>
  Promise.all([...sessions.values()].map((s) => end(s)));
