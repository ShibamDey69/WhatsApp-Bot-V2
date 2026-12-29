import { stripVTControlCharacters } from "node:util";
import { proto } from "baileys";
import clc from "cli-color";
import config from "../../config.js";

const MAX_FIELD_LENGTH = 80;

const BADGES = {
  system: clc.bgRed.whiteBright.bold,
  bot: clc.bgMagentaBright.black.bold,
  private: clc.bgGreenBright.black.bold,
  group: clc.bgCyanBright.black.bold,
};

const style = {
  time: clc.bgBlue.whiteBright.bold,
  self: clc.bgWhiteBright.black.bold,
  name: clc.magentaBright.bold,
  place: clc.yellowBright.bold,
  arrow: clc.greenBright.bold,
  command: clc.bgMagenta.whiteBright.bold,
  args: clc.greenBright,
  text: clc.whiteBright,
  meta: clc.blueBright.italic,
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
  { chat, fromMe, isGroup },
  getGroup,
  getChatName,
) {
  try {
    if (isGroup) {
      const group = await getGroup(chat);
      return `in ${clean(group?.subject || "a group")}`;
    }
    if (fromMe) return `to ${clean((await getChatName()) ?? "unknown")}`;
  } catch {
    return isGroup ? "in a group" : "to unknown";
  }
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
  return [style.command(` ${command} `), style.args(rest.join(" "))]
    .filter(Boolean)
    .join(" ");
}

export async function logMessage(message, getGroup, getChatName) {
  const { fromMe, kind, name, timestamp } = message;

  const category = BADGES[kind] ? kind : "system";
  const place = await describePlace(message, getGroup, getChatName);

  const sender = fromMe
    ? style.self(" You ")
    : name
      ? style.name(clean(name))
      : style.meta("unknown");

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
