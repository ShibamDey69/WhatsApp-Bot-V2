import { stripVTControlCharacters } from "node:util";
import { proto } from "baileys";
import chalk from "chalk";
import config from "../config.js";

const MAX_FIELD_LENGTH = 80;

const BADGES = {
  system: chalk.bgGray.whiteBright.bold,
  bot: chalk.bgMagentaBright.black.bold,
  private: chalk.bgGreenBright.black.bold,
  group: chalk.bgCyanBright.black.bold,
};

const style = {
  time: chalk.bgBlackBright.whiteBright,
  self: chalk.bgBlueBright.whiteBright.bold,
  name: chalk.magentaBright.bold,
  phone: chalk.blueBright,
  place: chalk.yellowBright.bold,
  arrow: chalk.gray,
  command: chalk.bgMagenta.whiteBright.bold,
  text: chalk.whiteBright,
  meta: chalk.italic.gray,
};

const clean = (value, maxLength = MAX_FIELD_LENGTH) => {
  const line = stripVTControlCharacters(String(value ?? ""))
    .replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]+/gu, " ")
    .trim();

  return line.length > maxLength ? `${line.slice(0, maxLength - 1)}…` : line;
};

const formatTime = (timestamp) =>
  new Date(timestamp).toLocaleTimeString("en-GB", { hour12: false });

async function describePlace(
  { chat, fromMe, isGroup, number },
  kind,
  phone,
  getGroup,
) {
  if (isGroup) {
    try {
      const group = await getGroup(chat);
      return `in ${clean(group?.subject || chat)}`;
    } catch {
      return `in ${clean(chat)}`;
    }
  }

  if (fromMe) return `to ${phone ?? clean(chat)}`;
  if (kind === "system" && !number) return `in ${clean(chat)}`;
  return "";
}

function formatBody({ text, type, stub }) {
  if (!text) {
    const stubName = proto.WebMessageInfo.StubType?.[stub];
    return style.meta(
      `[${stubName ?? type?.replace(/Message$/, "") ?? "empty"}]`,
    );
  }

  const body = clean(text);
  if (!body.startsWith(config.prefix)) return style.text(body);

  const [command, ...rest] = body.split(" ");
  return [style.command(` ${command} `), style.text(rest.join(" "))]
    .filter(Boolean)
    .join(" ");
}

export async function logMessage(message, getGroup) {
  const { fromMe, kind, name, number, timestamp } = message;

  const category = BADGES[kind] ? kind : "system";
  const phone = number ? `+${clean(number)}` : undefined;
  const place = await describePlace(message, category, phone, getGroup);

  const sender = fromMe
    ? style.self(" You ")
    : [name && style.name(clean(name)), phone && style.phone(`(${phone})`)]
        .filter(Boolean)
        .join(" ") || style.meta("unknown");

  const line = [
    style.time(` ${formatTime(timestamp)} `),
    BADGES[category](` ${category.toUpperCase().padEnd(7)} `),
    sender,
    place && style.place(place),
    style.arrow("›"),
    formatBody(message),
  ]
    .filter(Boolean)
    .join(" ");

  console.log(line);
}
