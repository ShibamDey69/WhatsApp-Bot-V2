import logger from "../utils/logger.js";
import { checkMonitor } from "./check.js";

const TICK_MS = 15_000;
const CONCURRENCY = 5;

const formatTime = (ms) =>
  new Date(ms).toLocaleTimeString("en-GB", { hour12: false });

function incidentText(monitor, result, time) {
  const { hostname } = new URL(monitor.url);
  return [
    `Website ${result.up ? "UP" : "DOWN"}`,
    hostname,
    result.code ? `HTTP status: ${result.code}` : "No response",
    `Detected: ${time}`,
  ].join("\n");
}

function slowText(monitor, result, time, slowNow) {
  const { hostname } = new URL(monitor.url);
  return [
    slowNow ? "Website SLOW" : "Website back to normal speed",
    hostname,
    `Response time: ${result.ms} ms`,
    `Detected: ${time}`,
  ].join("\n");
}

async function checkOne(sock, db, monitor) {
  const result = await checkMonitor(monitor);
  const now = Date.now();
  const firstCheck = monitor.status === null;
  const statusChanged = !firstCheck && (monitor.status === "up") !== result.up;
  const slowNow = Boolean(
    monitor.alertSlow && result.up && result.ms > monitor.slowThresholdMs,
  );
  const slowChanged = monitor.alertSlow && slowNow !== monitor.slowNow;

  await db.monitors.update(monitor.id, {
    status: result.up ? "up" : "down",
    lastCode: result.code,
    slowNow,
    lastCheckedAt: now,
    ...((statusChanged || firstCheck) && { lastChangedAt: now }),
  });

  const notify =
    monitor.notifyEvery ||
    statusChanged ||
    (firstCheck && !result.up) ||
    slowChanged;
  if (!notify) return;

  const time = formatTime(now);
  const text =
    statusChanged || firstCheck || monitor.notifyEvery
      ? incidentText(monitor, result, time)
      : slowText(monitor, result, time, slowNow);

  await sock
    .sendMessage(monitor.chat, { text })
    .catch((error) =>
      logger.warn({ err: error, id: monitor.id }, "monitor notification failed"),
    );
}

async function runWithLimit(items, limit, task) {
  const queue = [...items];
  const worker = async () => {
    while (queue.length) await task(queue.shift());
  };
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, worker));
}

// Checks every due website on a timer, independent of incoming messages.
export function startMonitoring(sock, db) {
  let stopped = false;
  let running = false;

  const tick = async () => {
    if (running || stopped) return;
    running = true;
    try {
      const due = await db.monitors.due(Date.now());
      await runWithLimit(due, CONCURRENCY, (monitor) =>
        checkOne(sock, db, monitor).catch((error) =>
          logger.warn({ err: error, id: monitor.id }, "monitor check failed"),
        ),
      );
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => tick(), TICK_MS).unref();
  tick();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
