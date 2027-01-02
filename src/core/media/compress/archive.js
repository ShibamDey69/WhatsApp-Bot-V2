import { join } from "node:path";
import { unzipSync, zipSync } from "fflate";
import fs from "fs-extra";
import { FFMPEG, run, withDir } from "./tools.js";

const STORED = /\.(jpe?g|png|gif|webp|mp3|mp4|m4a|ogg|zip|docx|xlsx|pptx|jar|gz|xz|7z|rar)$/i;
const IMAGE = /\.(jpe?g|png)$/i;
const MIN_IMAGE_BYTES = 20 * 1024;
const WORKERS = 3;

export const STEPS = [
  { jpg: 3, scale: 1 },
  { jpg: 6, scale: 1 },
  { jpg: 9, scale: 0.85 },
  { jpg: 12, scale: 0.7 },
  { jpg: 15, scale: 0.55 },
  { jpg: 18, scale: 0.4 },
  { jpg: 22, scale: 0.3 },
];

export const isZip = (buffer) =>
  buffer.length > 4 && buffer.readUInt32LE(0) === 0x04034b50;

export function pack(files, level = 9) {
  const entries = {};
  const names = Object.keys(files);
  names.sort((a, b) => (a === "mimetype" ? -1 : b === "mimetype" ? 1 : 0));
  for (const name of names) {
    const stored = name === "mimetype" || STORED.test(name) || name.endsWith("/");
    entries[name] = [files[name], { level: stored ? 0 : level }];
  }
  return Buffer.from(zipSync(entries, { level }));
}

export const zipFile = (name, buffer) => pack({ [name]: new Uint8Array(buffer) });

export async function shrinkImage(name, data, step, output = name) {
  const png = /\.png$/i.test(output);
  return withDir(async (dir) => {
    const input = join(dir, /\.png$/i.test(name) ? "in.png" : "in.jpg");
    const output = join(dir, png ? "out.png" : "out.jpg");
    await fs.writeFile(input, data);

    const palette = png && step.jpg >= 9
      ? "split[a][b];[a]palettegen=max_colors=256:reserve_transparent=1[p];[b][p]paletteuse=dither=sierra2_4a"
      : null;
    const filters = [
      step.scale !== 1 && `scale=trunc(iw*${step.scale}/2)*2:trunc(ih*${step.scale}/2)*2:flags=lanczos`,
      palette,
    ].filter(Boolean);
    const scale = filters.length ? ["-vf", filters.join(",")] : [];
    const encode = png
      ? ["-c:v", "png", "-compression_level", "9", "-pred", "mixed"]
      : ["-q:v", step.jpg, "-pix_fmt", "yuvj420p"];

    await run(FFMPEG, ["-y", "-v", "error", "-i", input, "-map_metadata", "-1", ...scale, "-frames:v", "1", ...encode, output]);
    const result = await fs.readFile(output);
    return result.length < data.length ? new Uint8Array(result) : data;
  });
}

export async function pool(items, task, workers = WORKERS) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (queue.length) await task(queue.shift());
    }),
  );
}

export async function repackZip(buffer, best, originalType) {
  const files = unzipSync(new Uint8Array(buffer));
  const note = (text) => ({ ext: originalType, note: text });

  if (best.offer(pack(files), note("Lossless repack"))) return;

  const images = Object.keys(files).filter(
    (name) => IMAGE.test(name) && files[name].length >= MIN_IMAGE_BYTES,
  );
  if (!images.length) return;

  for (const step of STEPS) {
    const next = { ...files };
    await pool(images, async (name) => {
      try {
        next[name] = await shrinkImage(name, files[name], step);
      } catch {}
    });
    const text = step.scale === 1
      ? `Embedded images re-encoded at high quality (q${step.jpg})`
      : `Embedded images re-encoded (q${step.jpg}) and resized to ${Math.round(step.scale * 100)}%`;
    if (best.offer(pack(next), note(text))) return;
  }
}
