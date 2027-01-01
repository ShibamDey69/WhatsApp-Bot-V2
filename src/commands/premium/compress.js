import config from "../../config.js";
import { CommandError } from "../../core/utils/errors.js";
import { compressFile, mimeFor } from "../../core/media/compress/index.js";
import { downloadFile, findFile, parseTarget } from "../../core/media/compress/source.js";

const formatSize = (bytes) =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(2)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

const usage = `Usage: ${config.prefix}compress <size> — for example ${config.prefix}compress 500kb or ${config.prefix}compress 2mb. Send or reply to an image or document.`;

export default {
  name: "compress",
  aliases: ["cmp", "shrink"],
  description: "Compress an image or document to a size like 500kb or 2mb (premium)",
  premium: true,
  trial: 3,
  cooldown: 10,
  media: true,
  thread: false,
  run: async ({ sock, args, chat, message }) => {
    const target = parseTarget(args);
    if (!target) throw new CommandError(usage);

    const source = findFile(message);
    if (!source) throw new CommandError(usage);

    const original = await downloadFile(source);
    if (original.length <= target) {
      throw new CommandError(
        `That file is already ${formatSize(original.length)}, under ${formatSize(target)}.`,
      );
    }

    const result = await compressFile(original, source.name, target);
    const base = source.name.replace(/\.[^.]+$/, "").replace(/[^\p{L}\p{N} ._-]/gu, "_") || "file";
    const saved = Math.round((1 - result.data.length / original.length) * 100);
    const summary = `${formatSize(original.length)} → ${formatSize(result.data.length)} (${saved}% smaller)`;

    await sock.sendMessage(
      chat,
      {
        document: result.data,
        mimetype: source.media.mimetype && result.ext === source.name.split(".").pop().toLowerCase()
          ? source.media.mimetype
          : mimeFor(result.ext),
        fileName: `${base}-compressed.${result.ext}`,
        caption: result.ok
          ? `${summary}\n${result.note}`
          : `Couldn't reach ${formatSize(target)}. Closest I could get: ${summary}\n${result.note}`,
      },
      { quoted: message },
    );
  },
};
