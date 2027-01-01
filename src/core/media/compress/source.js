import {
  downloadContentFromMessage,
  extractMessageContent,
  getContentType,
} from "baileys";
import { CommandError } from "../../utils/errors.js";

const KINDS = { imageMessage: "image", documentMessage: "document" };
const UNSUPPORTED = {
  videoMessage: "Videos",
  audioMessage: "Audio",
  stickerMessage: "Stickers",
};
const MAX_BYTES = 50 * 1024 * 1024;
const SIZE = /^(\d+(?:[.,]\d+)?)(kb|mb|k|m)$/i;

export function parseTarget(args) {
  const match = SIZE.exec(args.join("").replace(/\s+/g, ""));
  if (!match) return null;
  const amount = Number(match[1].replace(",", "."));
  const bytes = Math.round(amount * (match[2].toLowerCase().startsWith("m") ? 1024 * 1024 : 1024));
  return bytes >= 1024 ? bytes : null;
}

export function findFile(message) {
  const own = extractMessageContent(message.message);
  const ownType = getContentType(own);
  const quoted = extractMessageContent(own?.[ownType]?.contextInfo?.quotedMessage);

  for (const [content, type] of [[own, ownType], [quoted, getContentType(quoted)]]) {
    if (KINDS[type]) {
      const media = content[type];
      return { kind: KINDS[type], media, name: media.fileName || (type === "imageMessage" ? "image.jpg" : "file") };
    }
    if (UNSUPPORTED[type]) {
      throw new CommandError(`${UNSUPPORTED[type]} can't be compressed here. Send an image or a document.`);
    }
  }
  return null;
}

export async function downloadFile({ kind, media }) {
  if (Number(media.fileLength) > MAX_BYTES) {
    throw new CommandError("That file is too big. The limit is 50 MB.");
  }
  try {
    const chunks = [];
    for await (const chunk of await downloadContentFromMessage(media, kind)) chunks.push(chunk);
    return Buffer.concat(chunks);
  } catch (error) {
    throw new CommandError("Couldn't download that file. It may have expired, so send it again.", { cause: error });
  }
}
