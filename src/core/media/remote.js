import { randomUUID } from "node:crypto";
import fs from "fs-extra";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { CommandError } from "../utils/errors.js";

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

export async function sendRemoteMedia({ sock, chat, message, link, prefix = "media" }) {
  const path = join(tmpdir(), `${prefix}-${randomUUID()}`);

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
      fs.createWriteStream(path),
    );

    const type = mime.startsWith("image/") ? "image" : "video";
    await sock.sendMessage(chat, { [type]: { url: path } }, { quoted: message });
  } catch (error) {
    if (error instanceof CommandError) throw error;
    throw new CommandError("Failed to download the media.", { cause: error });
  } finally {
    await fs.remove(path).catch(() => {});
  }
}
