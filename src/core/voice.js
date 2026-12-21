import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { isJidGroup } from "baileys";
import ffmpeg from "ffmpeg-static";
import config from "../config.js";
import { jidUser } from "./access.js";
import { formatDuration } from "./format.js";
import logger from "./logger.js";

const TEMP_DIR = join(tmpdir(), "wa-bot-music");
const CALL_ANSWER_TIMEOUT_MS = 90_000;
const DOWNLOAD_ATTEMPTS = 3;
const SKIP_DELAY_MS = 1_500;
const PLAYBACK_GRACE_SECONDS = 20;
const QUEUE_PREVIEW_LIMIT = 10;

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
  if (callManager) return;

  if (ffmpeg) process.env.FFMPEG_PATH ??= ffmpeg;
  await rm(TEMP_DIR, { recursive: true, force: true });
  await import("node-datachannel");
  voip = await import("baileys-voip");
  callManager = voip.createCallManager(socket);
}

const createTrack = (video) => ({
  number: ++trackCounter,
  videoId: video.videoId,
  url: `https://youtu.be/${video.videoId}`,
  title: video.title,
  seconds: video.seconds,
  controller: new AbortController(),
});

function armTrackTimer(session, track, delayMs) {
  clearTimeout(track.timer);
  track.deadline = Date.now() + delayMs;
  track.timer = setTimeout(() => advance(session, track), delayMs);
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
      rm(directory, {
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
  const self = new Set(
    [socket.user?.id, socket.user?.lid].filter(Boolean).map(jidUser),
  );
  const listeners =
    session.call?.kind === "group"
      ? Array.from(session.call.participants ?? [], (participant) =>
          jidUser(participant?.jid ?? participant),
        ).filter((user) => !self.has(user)).length
      : 1;
  const idle = !listeners || !session.current;

  if (idle && !session.idleTimer) {
    session.idleTimer = setTimeout(
      () =>
        endSession(
          session,
          "Left the call: nobody listening or nothing queued for 2 minutes.",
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

async function advance(session, previous) {
  if (!isActive(session) || session.current !== previous) return;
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
    track = session.queue.shift() ?? null;
  }

  session.current = track;
  syncIdleTimer(session);

  if (!track) {
    say(session, `Queue finished. Add more with ${config.prefix}play.`);
    return;
  }

  track.file ??= downloadTrack(track);
  prefetch(session);

  const path = await track.file;
  if (!isActive(session) || session.current !== track) return;

  if (!path) {
    notifyFailure(session, track);
    return advance(session, track);
  }

  session.player.play(voip.createAudioResource(path));
  armTrackTimer(
    session,
    track,
    (track.seconds + PLAYBACK_GRACE_SECONDS) * 1000,
  );
  track.played = true;

  if (!replay) {
    say(
      session,
      `Now playing: *${track.title}* (${formatDuration(track.seconds)})\nRequested by ${track.requestedBy}`,
    );
  }
}

async function openCall(session) {
  try {
    const { CallStatus, AudioPlayerStatus, createAudioPlayer, entersState } =
      voip;

    session.call = isJidGroup(session.chat)
      ? await callManager.placeGroupCall(session.chat)
      : await callManager.place(session.chat);
    session.player = createAudioPlayer();

    session.call.on("stateChange", (_, to) => {
      if (to.status === CallStatus.Ended) {
        endSession(session, "The call ended.");
      }
    });
    session.call.on("error", (error) =>
      endSession(session, "Call error.", error),
    );
    for (const event of [
      "participantJoin",
      "participantLeave",
      "rosterUpdate",
    ]) {
      session.call.on(event, () => syncIdleTimer(session));
    }

    session.player.on("stateChange", (_, to) => {
      if (to.status === AudioPlayerStatus.Idle) {
        advance(session, session.current);
      }
    });
    session.player.on("error", (error) => {
      logger.warn({ err: error }, "audio player error");
      advance(session, session.current);
    });

    syncIdleTimer(session);
    await entersState(session.call, CallStatus.Active, CALL_ANSWER_TIMEOUT_MS);
    session.call.subscribe(session.player);
    session.ready = true;
    await advance(session, null);
  } catch (error) {
    endSession(session, "Couldn't start the call.", error);
  }
}

async function endSession(session, text, error) {
  if (!isActive(session)) return;

  sessions.delete(session.chat);
  clearTimeout(session.idleTimer);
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
      `Calling this ${isJidGroup(chat) ? "group" : "chat"}. Join the call to listen.`,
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

export function skip(chat) {
  const session = sessions.get(chat);
  const track = session?.current;
  if (!track) return NOTHING_PLAYING;

  track.skipped = true;
  session.player?.stop();
  setTimeout(() => advance(session, track), SKIP_DELAY_MS);
  return `Skipped *${track.title}*`;
}

export function pause(chat) {
  const session = sessions.get(chat);
  const track = session?.current;
  if (!track) return NOTHING_PLAYING;
  if (session.paused) return "Already paused.";
  if (typeof session.player?.pause !== "function") {
    return "Pause isn't supported by this voice engine.";
  }

  session.player.pause();
  session.paused = true;
  clearTimeout(track.timer);
  track.remainingMs = Math.max(0, (track.deadline ?? Date.now()) - Date.now());
  return `Paused *${track.title}*`;
}

export function resume(chat) {
  const session = sessions.get(chat);
  const track = session?.current;
  if (!track) return NOTHING_PLAYING;
  if (!session.paused) return "Not paused.";
  if (typeof session.player?.unpause !== "function") {
    return "Resume isn't supported by this voice engine.";
  }

  session.player.unpause();
  session.paused = false;
  armTrackTimer(
    session,
    track,
    track.remainingMs ?? (track.seconds + PLAYBACK_GRACE_SECONDS) * 1000,
  );
  return `Resumed *${track.title}*`;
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

export const shutdown = () =>
  Promise.all([...sessions.values()].map((session) => endSession(session)));
