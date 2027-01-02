import config from "../../config.js";
import { CommandError } from "../../core/utils/errors.js";
import { sendButtons } from "../../core/messaging/buttons.js";
import {
  formatInterval,
  INTERVAL_PRESETS,
  METHODS,
  parseInterval,
} from "../../core/monitor/presets.js";

const cmd = `${config.prefix}monitor`;
const MAX_PER_USER = 5;
const FIELDS = ["username", "password", "email", "number"];

const usage = (line) => new CommandError(`Usage: ${cmd} ${line}`);

async function owned(db, id, monitorId, owner) {
  const monitor = await db.monitors.get(monitorId);
  if (!monitor || (!owner && monitor.ownerId !== id)) {
    throw new CommandError(`No monitor "${monitorId}" of yours. See ${cmd} list.`);
  }
  return monitor;
}

const statusLine = (monitor) =>
  `*${monitor.id}* ${monitor.url}\n` +
  `${monitor.method} every ${formatInterval(monitor.intervalMs)} — ` +
  `${monitor.status ? monitor.status.toUpperCase() : "not checked yet"}` +
  (monitor.lastCode ? ` (${monitor.lastCode})` : "");

function configButtons(monitor) {
  const base = `${cmd} `;
  return [
    ...INTERVAL_PRESETS.slice(0, 4).map((preset) => [
      preset,
      `${base}interval ${monitor.id} ${preset}`,
    ]),
    ["GET", `${base}method ${monitor.id} GET`],
    ["POST", `${base}method ${monitor.id} POST`],
    [monitor.alertSlow ? "Down only" : "Down + slow", `${base}alert ${monitor.id} ${monitor.alertSlow ? "down" : "slow"}`],
    [monitor.notifyEvery ? "Only on change" : "Every check", `${base}notify ${monitor.id} ${monitor.notifyEvery ? "changes" : "every"}`],
  ];
}

const HELP = [
  `*${cmd} add <url>* — start monitoring a website (premium)`,
  `*${cmd} list* — your monitors and their status`,
  `*${cmd} status <id>* — one monitor's detail, with buttons to reconfigure`,
  `*${cmd} remove <id>* — stop monitoring it`,
  `*${cmd} interval <id> <${INTERVAL_PRESETS.join("|")}>* — check frequency (1m–24h)`,
  `*${cmd} method <id> <${METHODS.join("|")}>* — request method used to check it`,
  `*${cmd} alert <id> <down|slow>* — notify on downtime only, or also on slow responses`,
  `*${cmd} notify <id> <changes|every>* — message only on status change, or every check`,
  `*${cmd} set <id> <${FIELDS.join("|")}> <value>* — basic-auth username/password sent with each check; email/number are stored on the record only, for your own reference (not sent anywhere)`,
  `*${cmd} unset <id> <${FIELDS.join("|")}>* — clear one of those fields`,
].join("\n");

export default {
  name: "monitor",
  aliases: ["mon"],
  description: `Website uptime monitoring, checked in the background (premium). ${cmd} for the command list`,
  premium: true,
  trial: 1,
  quiet: true,
  thread: false,
  cooldown: 3,
  // Only adding a monitor spends a trial or needs premium; managing one is free.
  continues: ({ args }) => args[0]?.toLowerCase() !== "add",
  run: async ({ sock, db, args, chat, id, owner, message, reply }) => {
    const [sub, ...rest] = args;
    const send = (text, buttons) =>
      buttons ? sendButtons(sock, chat, text, buttons, message) : reply(text);

    switch (sub?.toLowerCase()) {
      case undefined:
        return reply(HELP);

      case "add": {
        const [url] = rest;
        if (!url) throw usage("add <url>");
        try {
          if (!/^https?:$/.test(new URL(url).protocol)) throw new Error();
        } catch {
          throw new CommandError("That doesn't look like a valid http(s) URL.");
        }

        if ((await db.monitors.countByOwner(id)) >= MAX_PER_USER) {
          throw new CommandError(`You can monitor at most ${MAX_PER_USER} websites.`);
        }
        if ((await db.monitors.count()) >= config.maxMonitors) {
          throw new CommandError("This bot is already monitoring as many websites as it can.");
        }

        const monitor = {
          ownerId: id,
          chat,
          url,
          method: "GET",
          intervalMs: parseInterval("5m"),
          alertSlow: false,
          slowThresholdMs: 5000,
          notifyEvery: false,
          username: null,
          password: null,
          email: null,
          number: null,
        };
        const monitorId = await db.monitors.add(monitor);

        return send(
          `Now monitoring *${url}* — checked every 5m, you'll hear about it going down or coming back up.\nID: *${monitorId}*`,
          configButtons({ id: monitorId, ...monitor }),
        );
      }

      case "list": {
        const monitors = await db.monitors.listByOwner(id);
        return reply(
          monitors.length
            ? monitors.map(statusLine).join("\n\n")
            : `You have no monitors. ${cmd} add <url> to start one.`,
        );
      }

      case "status": {
        const [monitorId] = rest;
        if (!monitorId) throw usage("status <id>");
        const monitor = await owned(db, id, monitorId, owner);
        return send(statusLine(monitor), configButtons(monitor));
      }

      case "remove": {
        const [monitorId] = rest;
        if (!monitorId) throw usage("remove <id>");
        await owned(db, id, monitorId, owner);
        await db.monitors.remove(monitorId);
        return reply(`Removed monitor *${monitorId}*.`);
      }

      case "interval": {
        const [monitorId, value] = rest;
        const intervalMs = parseInterval(value);
        if (!monitorId || !intervalMs) {
          throw usage(`interval <id> <${INTERVAL_PRESETS.join("|")}>`);
        }
        await owned(db, id, monitorId, owner);
        await db.monitors.update(monitorId, { intervalMs });
        return reply(`Checking *${monitorId}* every ${formatInterval(intervalMs)}.`);
      }

      case "method": {
        const [monitorId, method] = rest;
        const upper = method?.toUpperCase();
        if (!monitorId || !METHODS.includes(upper)) {
          throw usage(`method <id> <${METHODS.join("|")}>`);
        }
        await owned(db, id, monitorId, owner);
        await db.monitors.update(monitorId, { method: upper });
        return reply(`*${monitorId}* now checked with ${upper}.`);
      }

      case "alert": {
        const [monitorId, mode] = rest;
        if (!monitorId || !["down", "slow"].includes(mode)) {
          throw usage("alert <id> <down|slow>");
        }
        await owned(db, id, monitorId, owner);
        await db.monitors.update(monitorId, { alertSlow: mode === "slow" });
        return reply(
          mode === "slow"
            ? `*${monitorId}* will also alert on slow responses (over 5s).`
            : `*${monitorId}* will only alert when it's down.`,
        );
      }

      case "notify": {
        const [monitorId, mode] = rest;
        if (!monitorId || !["changes", "every"].includes(mode)) {
          throw usage("notify <id> <changes|every>");
        }
        await owned(db, id, monitorId, owner);
        await db.monitors.update(monitorId, { notifyEvery: mode === "every" });
        return reply(
          mode === "every"
            ? `*${monitorId}* will message on every check.`
            : `*${monitorId}* will only message on a change.`,
        );
      }

      case "set": {
        const [monitorId, field, ...value] = rest;
        if (!monitorId || !FIELDS.includes(field) || !value.length) {
          throw usage(`set <id> <${FIELDS.join("|")}> <value>`);
        }
        await owned(db, id, monitorId, owner);
        await db.monitors.update(monitorId, { [field]: value.join(" ") });
        return reply(`Set *${field}* on *${monitorId}*.`);
      }

      case "unset": {
        const [monitorId, field] = rest;
        if (!monitorId || !FIELDS.includes(field)) {
          throw usage(`unset <id> <${FIELDS.join("|")}>`);
        }
        await owned(db, id, monitorId, owner);
        await db.monitors.update(monitorId, { [field]: null });
        return reply(`Cleared *${field}* on *${monitorId}*.`);
      }

      default:
        return reply(HELP);
    }
  },
};
