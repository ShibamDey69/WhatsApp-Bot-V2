import { spawn } from "node:child_process";
import fs from "fs-extra";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { Worker } from "node:worker_threads";
import { isJidGroup } from "baileys";
import config from "../../config.js";
import { jidUser } from "../users/access.js";
import { getLink, removeLink, setLink } from "./links.js";
import { formatDuration } from "../utils/format.js";
import logger from "../utils/logger.js";
const TEMP_DIR = join(tmpdir(), "wa-bot-music");
const CALL_ANSWER_TIMEOUT_MS = 90_000;
const DOWNLOAD_ATTEMPTS = 3;
const SKIP_DELAY_MS = 1_500;
const PLAYBACK_GRACE_SECONDS = 20;
const QUEUE_PREVIEW_LIMIT = 150;
const REJOIN_DELAY_MS = 3_000;
const REJOIN_ATTEMPTS = 3;
const REJOIN_GIVE_UP_MS = 5 * 60_000;
const REWIND_SECONDS = 3;
const RECONNECTING = "Reconnecting to the call, try again in a moment.";
const FILLER_CHUNK = Buffer.alloc(3200);
for (let i = 0; i < FILLER_CHUNK.length; i += 2) {
  FILLER_CHUNK.writeInt16LE(Math.round(Math.random() * 120 - 60), i);
}
const NOTHING_PLAYING = "Nothing is playing here.";
const LOOP_MODES = {
  off: "off",
  none: "off",
  track: "track",
  song: "track",
  one: "track",
  queue: "queue",
  all: "queue",
};
const LOOP_CYCLE = ["off", "track", "queue"];
const LOOP_MESSAGES = {
  off: "Loop off.",
  track: "Looping the current track.",
  queue: "Looping the whole queue.",
};
const sessions = new Map();
const pendingRequests = new Map();
let voip;
let callManager;
let managerSocket;
let socket;
let musicWorker;
let trackCounter = 0;
let requestCounter = 0;
const isActive = (session) => sessions.get(session.chat) === session;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const trackLabel = (track) =>
  track.seconds
    ? `${track.title} (${formatDuration(track.seconds)})`
    : track.title;
const failureReason = (track) =>
  track.tooLong
    ? `Skipped (too long): ${track.title}`
    : `Couldn't download: ${track.title}`;
function say(session, text) {
  socket
    .sendMessage(session.chat, { text })
    .catch((error) =>
      logger.warn({ err: error, chat: session.chat }, "call message failed"),
    );
}
function notifyFailure(session, track) {
  if (track.notified) return;
  track.notified = true;
  say(session, failureReason(track));
}
function rejectPending(error) {
  for (const request of pendingRequests.values()) request.reject(error);
  pendingRequests.clear();
  musicWorker = null;
}
function getMusicWorker() {
  if (musicWorker) return musicWorker;
  musicWorker = new Worker(new URL("./music-worker.js", import.meta.url));
  musicWorker.unref();
  musicWorker.on("message", ({ id, result, error }) => {
    const request = pendingRequests.get(id);
    if (!request) return;
    pendingRequests.delete(id);
    if (error) request.reject(new Error(error));
    else request.resolve(result);
  });
  musicWorker.on("error", rejectPending);
  musicWorker.on("exit", () => rejectPending(new Error("Music worker exited")));
  return musicWorker;
}
function request(type, payload, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("aborted"));
    const worker = getMusicWorker();
    const id = ++requestCounter;
    const onAbort = () => {
      pendingRequests.delete(id);
      worker.postMessage({ type: "abort", id });
      reject(new Error("aborted"));
    };
    const settle = (callback) => (value) => {
      signal?.removeEventListener("abort", onAbort);
      callback(value);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    pendingRequests.set(id, {
      resolve: settle(resolve),
      reject: settle(reject),
    });
    worker.postMessage({ type, id, ...payload });
  });
}
async function loadEngine(sock) {
  socket = sock;
  if (!voip) {
    await fs.remove(TEMP_DIR);
    await import("node-datachannel");
    voip = await import("baileys-voip");
  }
  if (managerSocket === sock) return;
  // A new socket needs a new call manager.
  const old = callManager;
  for (const session of sessions.values()) {
    if (session.call) suspend(session);
  }
  managerSocket = sock;
  callManager = voip.createCallManager(sock);
  await old
    ?.destroy()
    .catch((error) => logger.warn({ err: error }, "old call manager cleanup"));
}

/** Freezes a session whose connection dropped. The queue and position are kept. */
function suspend(session) {
  const track = session.current;
  if (!session.suspended && track && !session.loading && !session.paused) {
    const played = (Date.now() - track.startedAt) / 1000;
    track.offset = Math.max(0, track.offset + played - REWIND_SECONDS);
  }
  clearTimeout(track?.timer);
  clearTimeout(session.idleTimer);
  session.idleTimer = null;
  session.suspended = true;
  session.ready = false;
  session.call = null; // makes the old call's and player's events stale
  session.decoder?.kill();
  session.player?.stop();
  session.giveUpTimer ??= setTimeout(
    () => endSession(session, "Couldn't reconnect to the call."),
    REJOIN_GIVE_UP_MS,
  );
}

async function rejoin(session) {
  await sleep(REJOIN_DELAY_MS);
  if (!isActive(session) || !session.suspended || session.call) return;
  if (session.rejoining) return;
  session.rejoining = true;
  try {
    await openCall(session);
  } finally {
    session.rejoining = false;
  }
  // Dropped again, or the attempt failed.
  if (isActive(session) && session.suspended && !session.call) rejoin(session);
}

/** Call this every time a socket reaches connection "open". */
export async function reconnected(sock) {
  if (!voip) return; // no call was ever started
  await loadEngine(sock);
  for (const session of sessions.values()) {
    if (session.suspended) rejoin(session);
  }
}

async function restore(session) {
  const track = session.current;
  if (track.skipped) return advance(session, track);
  if (session.loading === track) return; // advance() is still downloading it
  const path = await track.file;
  if (!isActive(session) || session.suspended || session.current !== track) {
    return;
  }
  if (!path) return advance(session, track);
  if (session.paused) playFiller(session);
  else playTrack(session, track, path);
  syncIdleTimer(session);
}

const createTrack = (video) => ({
  number: ++trackCounter,
  videoId: video.videoId,
  url: `https://youtu.be/${video.videoId}`,
  title: video.title,
  seconds: video.seconds,
  controller: new AbortController(),
});
function armTrackTimer(session, track) {
  clearTimeout(track.timer);
  const seconds = track.seconds - track.offset + PLAYBACK_GRACE_SECONDS;
  track.timer = setTimeout(() => advance(session, track), seconds * 1000);
}
async function findTracks(query) {
  const fitsLimit = (seconds) => seconds > 0 && seconds <= config.maxTrackSec;
  const videoId = query.match(/(?:v=|youtu\.be\/|shorts\/)([\w-]{11})/)?.[1];
  const listId = query.match(/[?&]list=([\w-]+)/)?.[1];
  if (listId && !videoId) {
    const playlist = await request("playlist", { listId });
    const videos = playlist.videos.filter(
      (video) => video.videoId && (!video.seconds || fitsLimit(video.seconds)),
    );
    return { list: videos.map(createTrack), name: playlist.title };
  }
  const video = videoId
    ? await request("search", { arg: { videoId } })
    : (await request("search", { arg: query })).find((result) =>
        fitsLimit(result.seconds),
      );
  return {
    list: video && fitsLimit(video.seconds) ? [createTrack(video)] : [],
  };
}
async function downloadTrack(track) {
  const { signal } = track.controller;
  if (!track.seconds) {
    try {
      const video = await request(
        "search",
        { arg: { videoId: track.videoId } },
        signal,
      );
      track.seconds = video?.seconds ?? 0;
    } catch {
      return null;
    }
    if (track.seconds > config.maxTrackSec) track.tooLong = true;
    if (!track.seconds || track.tooLong) return null;
  }
  for (
    let attempt = 1;
    attempt <= DOWNLOAD_ATTEMPTS && !signal.aborted;
    attempt++
  ) {
    try {
      return await request(
        "download",
        { url: track.url, outputDir: join(TEMP_DIR, String(track.number)) },
        signal,
      );
    } catch (error) {
      if (signal.aborted) return null;
      logger.warn({ err: error, attempt }, "track download failed");
      await sleep(1000 * attempt);
    }
  }
  return null;
}
function prefetch(session) {
  const track = session.queue[0];
  if (!track || track.file) return;
  track.file = downloadTrack(track);
  track.file.then((path) => {
    if (path || track.controller.signal.aborted || !isActive(session)) return;
    const index = session.queue.indexOf(track);
    if (index < 0) return;
    notifyFailure(session, track);
    session.queue.splice(index, 1);
    discardTrack(track);
    prefetch(session);
  });
}
function discardTrack(track) {
  clearTimeout(track.timer);
  track.controller.abort();
  const directory = join(TEMP_DIR, String(track.number));
  Promise.resolve(track.file)
    .then(() =>
      fs.rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 8,
        retryDelay: 400,
      }),
    )
    .catch((error) =>
      logger.warn({ err: error, directory }, "track cleanup failed"),
    );
}
function syncIdleTimer(session) {
  if (session.suspended) return;
  const self = new Set(
    [socket.user?.id, socket.user?.lid].filter(Boolean).map(jidUser),
  );
  const listeners =
    session.call?.kind === "group"
      ? Array.from(session.call.participants ?? [], (participant) =>
          jidUser(participant?.jid ?? participant),
        ).filter((user) => !self.has(user)).length
      : 1;
  const idle = !listeners || !session.current || session.paused;
  if (idle && !session.idleTimer) {
    session.idleTimer = setTimeout(
      () =>
        endSession(
          session,
          "Left the call: nothing playing or nobody listening for 2 minutes.",
        ),
      config.idleMs,
    );
  } else if (!idle && session.idleTimer) {
    clearTimeout(session.idleTimer);
    session.idleTimer = null;
  }
}
function retireTrack(session, track) {
  if (track.played && session.loop === "queue") {
    clearTimeout(track.timer);
    track.timer = undefined;
    track.played = false;
    track.skipped = false;
    session.queue.push(track);
  } else {
    discardTrack(track);
  }
}
function playRaw(session, stream) {
  session.player.play(
    voip.createAudioResource(stream, { inputType: voip.StreamType.Raw }),
  );
}
function playFiller(session) {
  const chunks = Math.ceil(config.idleMs / 100) + 100;
  try {
    playRaw(
      session,
      Readable.from(Array(chunks).fill(FILLER_CHUNK), { objectMode: false }),
    );
  } catch (error) {
    logger.warn({ err: error }, "couldn't play filler audio");
  }
}
function decode(session, path, offset) {
  const decoder = spawn(
    process.env.FFMPEG_PATH ?? "ffmpeg",
    /* prettier-ignore */ ["-loglevel", "error", "-ss", String(offset), "-i", path,               "-f", "s16le", "-ar", "16000", "-ac", "1", "pipe:1"],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  decoder.on("error", (error) => decoder.stdout.destroy(error));
  session.decoder = decoder;
  return decoder.stdout;
}
function playTrack(session, track, path) {
  session.decoder?.kill();
  const resource = track.offset
    ? voip.createAudioResource(decode(session, path, track.offset), {
        inputType: voip.StreamType.Raw,
        inlineVolume: true,
      })
    : voip.createAudioResource(path, { inlineVolume: true });
  resource.volume.setVolume((session.volume ?? 100) / 100);
  session.resource = resource;
  session.player.play(resource);
  track.startedAt = Date.now();
  armTrackTimer(session, track);
}
async function advance(session, previous) {
  if (!isActive(session) || session.suspended) return;
  if (session.current !== previous) return;
  session.paused = false;
  const replay = Boolean(
    previous?.played && !previous.skipped && session.loop === "track",
  );
  let track;
  if (replay) {
    clearTimeout(previous.timer);
    track = previous;
  } else {
    if (previous) retireTrack(session, previous);
    session.queue.push(...(session.rotate ?? []));
    session.rotate = null;
    track = session.queue.shift() ?? null;
  }
  session.current = track;
  session.loading = track;
  syncIdleTimer(session);
  if (!track) {
    session.loading = null;
    playFiller(session);
    say(session, `Queue finished. Add more with ${config.prefix}play.`);
    return;
  }
  track.file ??= downloadTrack(track);
  prefetch(session);
  const pending = Symbol();
  if ((await Promise.race([track.file, pending])) === pending) {
    if (!isActive(session) || session.current !== track) return;
    playFiller(session);
    say(session, `Downloading *${track.title}*...`);
  }
  const path = await track.file;
  if (!isActive(session) || session.current !== track) return;
  if (!path) {
    notifyFailure(session, track);
    return advance(session, track);
  }
  track.offset = 0;
  track.played = true;
  if (session.suspended) {
    session.loading = null; // restore() starts it after rejoining
    return;
  }
  if (!session.paused) playTrack(session, track, path);
  session.loading = null;
  if (!replay) {
    say(
      session,
      `Now playing: *${track.title}* (${formatDuration(track.seconds)})\nRequested by ${track.requestedBy}`,
    );
  }
}
async function openCall(session) {
  const manager = callManager;
  let call;
  const stale = () => session.call !== call;
  try {
    const { CallStatus, AudioPlayerStatus, createAudioPlayer, entersState } =
      voip;
    if (isJidGroup(session.chat)) {
      session.link ??= await getLink(session.chat);
      if (!session.link) {
        session.link = (await manager.createCallLink("audio")).url;
        await setLink(session.chat, session.link);
      }
      if (!session.linkShared) {
        session.linkShared = true;
        say(session, `Tap to join the music call:\n${session.link}`);
      }
      call = await manager.joinCallLink(session.link);
    } else {
      call = await manager.place(session.chat);
    }
    if (!isActive(session) || manager !== callManager) {
      await call.hangup();
      return;
    }
    session.call = call;
    const player = createAudioPlayer();
    session.player = player;
    call.on("stateChange", (_, to) => {
      if (stale() || to.status !== CallStatus.Ended) return;
      const { by = "unknown", reason, detail } = to.endReason ?? {};
      const why = [by, reason, detail].filter(Boolean).join(", ");
      logger.warn(`call ended: ${why}`);
      if (by === "connection") suspend(session);
      else endSession(session, `The call ended (${why}).`);
    });
    call.on("error", (error) => {
      if (stale()) return;
      const participants = call.participants.length;
      if (call.status === CallStatus.Active) {
        logger.warn({ participants, err: error }, "call error, staying in the call");
        return;
      }
      endSession(session, `Call error: ${error.message}`, error);
    });
    for (const event of [
      "participantJoin",
      "participantLeave",
      "rosterUpdate",
    ]) {
      call.on(event, () => {
        if (!stale()) syncIdleTimer(session);
      });
    }
    const next = () => {
      if (stale()) return;
      if (session.current && !session.loading && !session.paused) {
        advance(session, session.current);
      }
    };
    player.on("stateChange", (_, to) => {
      if (to.status === AudioPlayerStatus.Idle) next();
    });
    player.on("error", (error) => {
      logger.warn({ err: error }, "audio player error");
      next();
    });
    syncIdleTimer(session);
    const joinTimeout = isJidGroup(session.chat)
      ? config.idleMs
      : CALL_ANSWER_TIMEOUT_MS;
    await entersState(call, CallStatus.Active, joinTimeout);
    if (!isActive(session) || stale()) return;
    call.subscribe(player);
    const resuming = session.suspended;
    session.suspended = false;
    session.ready = true;
    session.attempts = 0;
    clearTimeout(session.giveUpTimer);
    session.giveUpTimer = null;
    syncIdleTimer(session);
    if (resuming && session.current) await restore(session);
    else await advance(session, null);
  } catch (error) {
    // Stale: the session ended or the connection dropped while we were waiting.
    if (!isActive(session) || manager !== callManager) return;
    if (call && stale()) return;
    // Joined the link, but nobody else was there.
    if (call && isJidGroup(session.chat)) {
      endSession(session, "Left the call: nobody joined for 2 minutes.");
      return;
    }
    session.attempts = (session.attempts ?? 0) + 1;
    if (session.suspended && session.attempts < REJOIN_ATTEMPTS) {
      logger.warn({ err: error }, "rejoin failed, retrying");
      session.call = null;
      await call?.hangup().catch(() => {});
      return;
    }
    if (isJidGroup(session.chat)) await removeLink(session.chat);
    endSession(session, "Couldn't start the call.", error);
  }
}

async function endSession(session, text, error) {
  if (!isActive(session)) return;
  sessions.delete(session.chat);
  clearTimeout(session.idleTimer);
  clearTimeout(session.giveUpTimer);
  session.decoder?.kill();
  if (error) logger.error({ err: error }, "voice call failed");
  for (const track of [session.current, ...session.queue]) {
    if (track) discardTrack(track);
  }
  try {
    session.player?.stop();
    await session.call?.hangup();
  } catch (hangupError) {
    logger.warn({ err: hangupError }, "hangup failed");
  }
  if (text) say(session, text);
}
async function startFirstTrack(session) {
  while (session.queue.length) {
    const track = session.queue[0];
    say(session, `Downloading *${track.title}*...`);
    track.file ??= downloadTrack(track);
    if (await track.file) return { track };
    session.queue.shift();
    discardTrack(track);
    if (!session.queue.length) return { failure: failureReason(track) };
    notifyFailure(session, track);
  }
  return {};
}
export async function play(sock, chat, query, requestedBy) {
  let session = sessions.get(chat);
  if (!session && sessions.size >= config.maxCalls) {
    return `All ${config.maxCalls} call slots are in use right now. Try again when one ends.`;
  }
  if (session && session.queue.length >= config.maxQueue) {
    return `Queue is full (${config.maxQueue}).`;
  }
  if (!session) {
    session = {
      chat,
      queue: [],
      current: null,
      ready: false,
      loop: "off",
      paused: false,
    };
    sessions.set(chat, session);
  }
  const fresh = !session.opening && !session.call;
  if (fresh) session.opening = true;
  const fail = (text) => {
    if (fresh) {
      if (session.queue.length) openCall(session);
      else if (isActive(session)) sessions.delete(chat);
    }
    return text;
  };
  try {
    await loadEngine(sock);
  } catch (error) {
    logger.error({ err: error }, "voice engine failed to load");
    return fail(
      "Voice engine isn't available. Check the install (baileys-voip, node-datachannel).",
    );
  }
  let found;
  try {
    found = await findTracks(query);
  } catch (error) {
    logger.error({ err: error }, "track search failed");
    return fail("Search failed.");
  }
  const { list, name } = found;
  if (!list.length) {
    return fail(
      name
        ? "That playlist is empty, private or has no usable tracks."
        : `No result under ${Math.round(config.maxTrackSec / 60)} minutes.`,
    );
  }
  const added = list.slice(
    0,
    Math.max(0, config.maxQueue - session.queue.length),
  );
  const skipped = list.length - added.length;
  for (const track of added) {
    track.requestedBy = requestedBy;
    session.queue.push(track);
  }
  const firstPosition = session.queue.length - added.length + 1;
  if (fresh) {
    const { track: first, failure } = await startFirstTrack(session);
    if (!first) return fail(failure ?? failureReason(added[0]));
    openCall(session);
    const remaining = session.queue.length - 1;
    return [
      isJidGroup(chat)
        ? "Join with the call link to listen."
        : "Calling this chat. Answer to listen.",
      trackLabel(first),
      name && remaining > 0 ? `+${remaining} more from *${name}*` : null,
      skipped > 0 ? `(${skipped} not added, queue limit)` : null,
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (session.ready && !session.current) advance(session, null);
  else prefetch(session);
  if (!name) return `Queued #${session.queue.length}: ${trackLabel(added[0])}`;
  const limitNote = skipped > 0 ? `, ${skipped} not added (queue limit)` : "";
  return `Queued ${added.length} tracks from *${name}* (#${firstPosition}-#${session.queue.length})${limitNote}`;
}
export function skip(chat, argument) {
  const session = sessions.get(chat);
  const track = session?.current;
  if (!track) return NOTHING_PLAYING;
  if (session.suspended) return RECONNECTING;
  const count = argument === undefined ? 1 : Number(argument);
  if (!Number.isInteger(count) || count < 1) {
    return `Use: ${config.prefix}skip [number]`;
  }
  if (track.skipped) return "Already skipping, try again in a moment.";
  const extra = session.queue.splice(0, count - 1);
  if (session.loop === "queue") session.rotate = extra;
  else extra.forEach(discardTrack);
  track.skipped = true;
  session.player?.stop();
  setTimeout(() => advance(session, track), SKIP_DELAY_MS);
  return extra.length
    ? `Skipped ${extra.length + 1} songs.`
    : `Skipped *${track.title}*`;
}
export function pause(chat) {
  const session = sessions.get(chat);
  const track = session?.current;
  if (!track) return NOTHING_PLAYING;
  if (session.suspended) return RECONNECTING;
  if (session.paused) return "Already paused.";
  session.paused = true;
  if (!session.loading) {
    track.offset += (Date.now() - track.startedAt) / 1000;
    clearTimeout(track.timer);
    playFiller(session);
    session.decoder?.kill();
  }
  syncIdleTimer(session);
  return `Paused *${track.title}*`;
}
export async function resume(chat) {
  const session = sessions.get(chat);
  const track = session?.current;
  if (!track) return NOTHING_PLAYING;
  if (session.suspended) return RECONNECTING;
  if (!session.paused) return "Not paused.";
  if (!session.loading) {
    const path = await track.file;
    if (session.current !== track || !session.paused || !isActive(session)) {
      return null;
    }
    playTrack(session, track, path);
  }
  session.paused = false;
  syncIdleTimer(session);
  return `Resumed *${track.title}*`;
}
export function volume(chat, argument) {
  const session = sessions.get(chat);
  if (!session) return NOTHING_PLAYING;
  if (argument === undefined) return `Volume: ${session.volume ?? 100}%`;
  const level = Number(String(argument).replace("%", ""));
  if (!Number.isInteger(level) || level < 0 || level > 200) {
    return `Use: ${config.prefix}volume [0-200]`;
  }
  session.volume = level;
  session.resource?.volume.setVolume(level / 100);
  return `Volume set to ${level}%`;
}
export function loop(chat, argument) {
  const session = sessions.get(chat);
  if (!session) return NOTHING_PLAYING;
  const mode = argument
    ? LOOP_MODES[String(argument).toLowerCase()]
    : LOOP_CYCLE[
        (LOOP_CYCLE.indexOf(session.loop ?? "off") + 1) % LOOP_CYCLE.length
      ];
  if (!mode) return `Use: ${config.prefix}loop [off|track|queue]`;
  session.loop = mode;
  return LOOP_MESSAGES[mode];
}
export function stop(chat) {
  const session = sessions.get(chat);
  if (!session) return NOTHING_PLAYING;
  endSession(session, "Stopped. Left the call.");
  return null;
}
export function queue(chat) {
  const session = sessions.get(chat);
  if (!session) return NOTHING_PLAYING;
  const lines = session.queue
    .slice(0, QUEUE_PREVIEW_LIMIT)
    .map((track, index) => `${index + 1}. ${trackLabel(track)}`);
  if (session.queue.length > QUEUE_PREVIEW_LIMIT) {
    lines.push(`…and ${session.queue.length - QUEUE_PREVIEW_LIMIT} more`);
  }
  const flags = [
    session.paused ? "paused" : null,
    session.loop === "track" ? "loop: track" : null,
    session.loop === "queue" ? "loop: queue" : null,
  ].filter(Boolean);
  return [
    session.current
      ? `Now playing: *${session.current.title}* (${formatDuration(session.current.seconds)})`
      : "Nothing playing yet.",
    flags.length ? flags.join(" · ") : null,
    ...lines,
  ]
    .filter(Boolean)
    .join("\n");
}
export function shuffle(chat) {
  const session = sessions.get(chat);
  if (!session) return NOTHING_PLAYING;
  if (!session.queue.length) {
    return session.current
      ? "Nothing queued to shuffle — only the current song is playing."
      : NOTHING_PLAYING;
  }
  for (let i = session.queue.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [session.queue[i], session.queue[j]] = [session.queue[j], session.queue[i]];
  }
  return `Shuffled ${session.queue.length} songs in the queue.`;
}

export const shutdown = () =>
  Promise.all([...sessions.values()].map((session) => endSession(session)));
