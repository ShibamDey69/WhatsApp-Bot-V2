import { extname } from "node:path";
import { CommandError } from "../../utils/errors.js";
import { isZip, repackZip, zipFile } from "./archive.js";
import { Best } from "./best.js";
import { compressImage, compressImageWithJimp } from "./images.js";
import { recompressPdfImages } from "./pdf-images.js";
import { compressPdf } from "./pdf.js";
import { FFMPEG, hasTool, oneAtATime } from "./tools.js";

const IMAGE_EXT = new Set(["jpg", "jpeg", "png", "gif", "webp", "bmp", "tif", "tiff", "heic", "heif", "avif"]);
const MIME = {
  jpg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp",
  pdf: "application/pdf", zip: "application/zip",
};

const starts = (buffer, text, offset = 0) =>
  buffer.subarray(offset, offset + text.length).toString("latin1") === text;

export function detect(buffer, name) {
  const ext = extname(name).slice(1).toLowerCase();
  if (starts(buffer, "%PDF")) return "pdf";
  if (isZip(buffer)) return "zip";
  if (
    buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ||
    starts(buffer, "\x89PNG") || starts(buffer, "GIF8") || starts(buffer, "BM") ||
    (starts(buffer, "RIFF") && starts(buffer, "WEBP", 8)) ||
    starts(buffer, "II*\0") || starts(buffer, "MM\0*") ||
    (starts(buffer, "ftyp", 4) && /avif|heic|heix|mif1|msf1/.test(buffer.subarray(8, 16).toString("latin1")))
  ) {
    return "image";
  }
  if (IMAGE_EXT.has(ext)) return "image";
  return ext === "pdf" ? "pdf" : "other";
}

export const mimeFor = (ext) => MIME[ext] ?? "application/octet-stream";

async function attempt(stage, causes) {
  try {
    await stage();
  } catch (error) {
    causes.push(error);
  }
}

async function compress(buffer, name, target) {
  const kind = detect(buffer, name);
  const ext = extname(name).slice(1).toLowerCase() || "bin";
  const best = new Best(target, buffer.length);
  const causes = [];
  const stages = [];

  if (kind === "image") {
    stages.push(() => compressImage(buffer, best));
    const isPng = buffer.subarray(0, 4).toString("latin1") === "\x89PNG";
    stages.push(() => compressImageWithJimp(buffer, best, isPng));
  } else if (kind === "pdf") {
    stages.push(() => compressPdf(buffer, best));
    stages.push(() => recompressPdfImages(buffer, best));
  } else if (kind === "zip") {
    stages.push(() => repackZip(buffer, best, ext));
  }

  for (const stage of stages) {
    if (best.fit) break;
    if (kind === "image" && best.smallest && stage !== stages[0]) break;
    await attempt(stage, causes);
  }

  if (!best.fit && kind !== "zip") {
    await attempt(async () => {
      const base = best.smallest ? best.smallest.data : buffer;
      const inner = best.smallest ? `${name.replace(/\.[^.]+$/, "")}.${best.smallest.ext}` : name;
      best.offer(zipFile(inner, base), { ext: "zip", note: "Lossless ZIP archive" });
    }, causes);
  }

  const result = best.result;
  const saved = result ? 1 - result.data.length / buffer.length : 0;
  if (!result || (!result.ok && saved < 0.03)) {
    if (kind !== "other" && !(await hasTool(FFMPEG))) {
      throw new CommandError(
        "ffmpeg isn't installed on the server, so I can't compress this. Install it and try again.",
        causes.length ? { cause: causes[0] } : undefined,
      );
    }
    if (kind === "pdf" && !(await hasTool("gs"))) {
      throw new CommandError(
        "I couldn't shrink that PDF. Ghostscript isn't installed on the server, and it is needed to compress PDFs that don't hold plain JPEG images.",
        causes.length ? { cause: causes[0] } : undefined,
      );
    }
    throw new CommandError(
      "I couldn't make that file any smaller.",
      causes.length ? { cause: causes[0] } : undefined,
    );
  }
  return { ...result, causes };
}

export const compressFile = (buffer, name, target) =>
  oneAtATime(() => compress(buffer, name, target));
