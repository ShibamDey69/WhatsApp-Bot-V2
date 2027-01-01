import { join } from "node:path";
import fs from "fs-extra";
import { bestLevel } from "./best.js";
import { FFMPEG, FFPROBE, run, withDir } from "./tools.js";

const JPEG_FLOOR = [2, 3, 4, 5, 6, 8, 10, 12, 14];
const WEBP_FLOOR = [98, 95, 92, 88, 84, 80, 76, 72, 68];
const SCALES = [0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.12];
const LOSSLESS_CODECS = new Set(["png", "bmp", "tiff", "gif", "pam", "ppm"]);
const ALPHA = /rgba|bgra|argb|abgr|yuva|gbrap|ya8|ya16|pal8/;

const PNG = ["-c:v", "png", "-compression_level", "9", "-pred", "mixed"];
const PALETTE =
  "split[a][b];[a]palettegen=max_colors=256:reserve_transparent=1[p];[b][p]paletteuse=dither=sierra2_4a";
const GIF_PALETTE =
  "split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle";

const STILL = {
  jpg: { label: "JPEG", args: (q) => ["-q:v", q, "-pix_fmt", "yuvj420p"], floor: JPEG_FLOOR },
  webp: { label: "WebP", args: (q) => ["-c:v", "libwebp", "-quality", q, "-compression_level", "6"], floor: WEBP_FLOOR },
};

const percent = (scale) => `${Math.round(scale * 100)}%`;

async function probe(file) {
  const { stdout } = await run(FFPROBE, [
    "-v", "error", "-count_packets", "-select_streams", "v:0",
    "-show_entries", "stream=codec_name,width,height,pix_fmt,nb_read_packets",
    "-of", "json", file,
  ]);
  const stream = JSON.parse(stdout).streams?.[0];
  if (!stream) throw new Error("no image stream");
  return {
    codec: stream.codec_name,
    width: stream.width,
    alpha: ALPHA.test(stream.pix_fmt ?? ""),
    frames: Number(stream.nb_read_packets) || 1,
  };
}

function converter(dir, input) {
  let count = 0;
  return async ({ ext, scale = 1, vf = [], args, single = true }) => {
    const out = join(dir, `out-${++count}.${ext}`);
    const filters = [
      scale !== 1 && `scale=trunc(iw*${scale}/2)*2:trunc(ih*${scale}/2)*2:flags=lanczos`,
      ...vf,
    ].filter(Boolean);

    await run(FFMPEG, [
      "-y", "-v", "error", "-i", input, "-map_metadata", "-1",
      ...(filters.length ? ["-vf", filters.join(",")] : []),
      ...(single ? ["-frames:v", "1"] : []),
      ...args, out,
    ]);
    const data = await fs.readFile(out);
    await fs.remove(out);
    return data;
  };
}

async function lossless(convert, best) {
  const steps = [
    ["png", PNG, [], "Lossless PNG"],
    ["webp", ["-c:v", "libwebp", "-lossless", "1", "-compression_level", "6"], [], "Lossless WebP"],
    ["png", PNG, [PALETTE], "PNG with an optimized 256-color palette"],
  ];
  for (const [ext, args, vf, note] of steps) {
    if (best.offer(await convert({ ext, args, vf }), { ext, note })) return true;
  }
  return false;
}

async function still(convert, info, best) {
  if (LOSSLESS_CODECS.has(info.codec) && (await lossless(convert, best))) return;

  const ext = info.alpha ? "webp" : "jpg";
  const format = STILL[ext];
  const attempt = (scale, note) => async (level) => {
    const data = await convert({ ext, scale, args: format.args(level) });
    return [data, { ext, note: note(level) }];
  };

  const quality = (level) => (ext === "jpg" ? `q${level}` : `quality ${level}`);
  for (const scale of [1, ...SCALES]) {
    if (info.width * scale < 48) break;
    const note = (l) =>
      scale === 1
        ? `${format.label} (${quality(l)})`
        : `${format.label} (${quality(l)}), resized to ${percent(scale)}`;
    if (await bestLevel(format.floor, attempt(scale, note), best)) return;
  }
}

async function animated(convert, info, best) {
  const ratio = best.target / best.original;
  const scales = [1, 0.75, 0.55, 0.4, 0.3, 0.2].filter((scale) => scale * scale >= ratio * 0.6);
  for (const scale of scales.length ? scales : [0.2]) {
    if (info.codec === "webp") {
      const attempt = async (level) => [
        await convert({
          ext: "webp", scale, single: false,
          args: ["-c:v", "libwebp_anim", "-quality", level, "-loop", "0"],
        }),
        { ext: "webp", note: `Animated WebP (quality ${level}), resized to ${percent(scale)}` },
      ];
      if (await bestLevel(WEBP_FLOOR, attempt, best)) return;
      continue;
    }

    for (const fps of [null, 10]) {
      const data = await convert({
        ext: "gif", scale, single: false, args: ["-loop", "0"],
        vf: [fps && `fps=${fps}`, GIF_PALETTE],
      });
      const note = `GIF resized to ${percent(scale)}${fps ? ` at ${fps} fps` : ""}`;
      if (best.offer(data, { ext: "gif", note })) return;
    }
  }
}

export function compressImage(buffer, best) {
  return withDir(async (dir) => {
    const input = join(dir, "input");
    await fs.writeFile(input, buffer);

    const info = await probe(input);
    const convert = converter(dir, input);
    const move = info.frames > 1 && ["gif", "webp"].includes(info.codec) ? animated : still;
    await move(convert, info, best);
  });
}

export async function compressImageWithJimp(buffer, best, isPng) {
  const { Jimp } = await import("jimp");
  const image = await Jimp.read(buffer);
  const keepPng = isPng && image.hasAlpha();
  const ext = keepPng ? "png" : "jpg";

  for (const scale of [1, ...SCALES]) {
    const picture = scale === 1 ? image : image.clone().scale(scale);
    if (picture.width < 48) break;
    const note = (quality) =>
      `${scale === 1 ? "Re-encoded" : `Resized to ${percent(scale)}`}${keepPng ? "" : ` (quality ${quality})`}`;
    const attempt = async (quality) => [
      await (keepPng
        ? picture.getBuffer("image/png", { deflateLevel: 9 })
        : picture.getBuffer("image/jpeg", { quality })),
      { ext, note: note(quality) },
    ];
    if (await bestLevel(keepPng ? [100] : [95, 90, 85, 80, 75, 70], attempt, best)) return;
  }
}
