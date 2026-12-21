import {
  downloadMediaMessage,
  extractMessageContent,
  getContentType,
} from "baileys";

const MAX_ITEM_BYTES = 10 * 1024 * 1024;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;

const cache = new Map();
let cachedBytes = 0;

export async function cacheViewOnce(sock, message) {
  const content = extractMessageContent(message.message);
  const type = getContentType(content);
  const media = content?.[type];

  if (!media?.viewOnce || Number(media.fileLength) > MAX_ITEM_BYTES) return;

  const buffer = await downloadMediaMessage(
    message,
    "buffer",
    {},
    {
      logger: sock.logger,
      reuploadRequest: sock.updateMediaMessage,
    },
  );

  cache.set(message.key.id, { type, media, buffer });
  cachedBytes += buffer.length;

  for (const [id, item] of cache) {
    if (cachedBytes <= MAX_CACHE_BYTES) break;
    cachedBytes -= item.buffer.length;
    cache.delete(id);
  }
}

export const getViewOnce = (id) => cache.get(id);
