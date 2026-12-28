import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import config from "../../config.js";
import { CommandError } from "../../core/errors.js";
import { getSocialMedia, isSocialUrl } from "../../core/snapsave.js";

const MAX_ITEMS = 10;
const MAX_BYTES = 100 * 1024 * 1024;

const limitSize = () => {
  let size = 0;
  return new Transform({
    transform(chunk, _, done) {
      size += chunk.length;
      done(
        size > MAX_BYTES ? new CommandError("The file is over 100 MB.") : null,
        chunk,
      );
    },
  });
};

async function sendMedia({ sock, chat, message, link }) {
  const path = join(tmpdir(), `social-${randomUUID()}`);

  try {
    const response = await fetch(link, {
      signal: AbortSignal.timeout(120_000),
    });
    const mime = response.headers.get("content-type") ?? "";

    if (!response.ok || mime.startsWith("text/")) {
      throw new Error(`bad media response: HTTP ${response.status} ${mime}`);
    }

    await pipeline(
      Readable.fromWeb(response.body),
      limitSize(),
      createWriteStream(path),
    );

    const type = mime.startsWith("image/") ? "image" : "video";
    await sock.sendMessage(chat, { [type]: { url: path } }, { quoted: message });
  } catch (error) {
    if (error instanceof CommandError) throw error;
    throw new CommandError("Failed to download the media.", { cause: error });
  } finally {
    await unlink(path).catch(() => {});
  }
}

export default {
  name: "igdl",
  aliases: ["ig", "instagram", "fbdl", "fb"],
  description: "Download Instagram or Facebook media via URL",
  cooldown: 4,
  run: async ({ sock, args, chat, message }) => {
    const [url] = args;

    if (!url) throw new CommandError(`Usage: ${config.prefix}igdl <url>`);
    if (!isSocialUrl(url)) {
      throw new CommandError("Invalid Instagram or Facebook URL.");
    }

    const links = await getSocialMedia(url);
    for (const link of links.slice(0, MAX_ITEMS)) {
      await sendMedia({ sock, chat, message, link });
    }
  },
};
