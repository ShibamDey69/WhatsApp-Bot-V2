import { jidNormalizedUser } from "baileys";

export const jidUser = (jid) => String(jid).split(/[:@]/)[0];

export async function userId(sock, jid) {
  const normalized = jidNormalizedUser(jid);

  if (normalized.endsWith("@lid") || normalized.endsWith("@g.us")) {
    return normalized;
  }

  const lid = await sock.signalRepository.lidMapping.getLIDForPN(normalized);
  return lid ?? normalized;
}

export async function resolveUser(sock, { mentions, number, quoted, chat }) {
  const jid =
    mentions[0] ?? (number && `${number}@s.whatsapp.net`) ?? quoted ?? chat;
  return userId(sock, jid);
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
