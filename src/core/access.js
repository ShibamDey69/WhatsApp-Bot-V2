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
