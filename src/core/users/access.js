import { jidNormalizedUser } from "baileys";
import config from "../../config.js";
import { CommandError } from "../utils/errors.js";

export const jidUser = (jid) => String(jid).split(/[:@]/)[0];

export async function userId(sock, jid) {
  const normalized = jidNormalizedUser(jid);

  if (normalized.endsWith("@lid") || normalized.endsWith("@g.us")) {
    return normalized;
  }

  const lid = await sock.signalRepository.lidMapping.getLIDForPN(normalized);
  return lid ?? normalized;
}

// The user or group a command acts on: a mention, a replied message, or else the
// current chat. Typed text is rejected so a typo never acts on the wrong chat.
export async function targetId(sock, { args, mentions, quoted, chat }, usage) {
  if (args.some((arg) => !arg.startsWith("@"))) {
    throw new CommandError(`Usage: ${config.prefix}${usage}`);
  }
  return userId(sock, mentions[0] ?? quoted ?? chat);
}

const ownerLids = new Map();

async function ownerLid(sock, number) {
  if (!ownerLids.has(number)) {
    const lid = await sock.signalRepository.lidMapping.getLIDForPN(
      `${number}@s.whatsapp.net`,
    );
    if (!lid) return undefined;
    ownerLids.set(number, jidNormalizedUser(lid));
  }
  return ownerLids.get(number);
}

export async function isOwnerId(sock, id, ownerNumbers) {
  for (const number of ownerNumbers) {
    if ((await ownerLid(sock, number)) === id) return true;
  }
  return !id.endsWith("@lid") && ownerNumbers.has(jidUser(id));
}
