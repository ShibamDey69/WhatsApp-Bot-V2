import { FFMPEG, FFPROBE, run } from "./tools.js";

const ALPHA = /rgba|bgra|argb|abgr|yuva|gbrap|ya8|ya16|pal8/;

export async function probeWithFfprobe(file) {
  const { stdout } = await run(FFPROBE, [
    "-v", "error", "-count_packets", "-select_streams", "v:0",
    "-show_entries", "stream=codec_name,width,pix_fmt,nb_read_packets",
    "-of", "json", file,
  ]);
  const stream = JSON.parse(stdout).streams?.[0];
  if (!stream?.width) throw new Error("no image stream");
  return {
    codec: stream.codec_name,
    alpha: ALPHA.test(stream.pix_fmt ?? ""),
    width: stream.width,
    frames: Number(stream.nb_read_packets) || 1,
  };
}

export async function probeWithFfmpeg(file) {
  const { stderr } = await run(FFMPEG, [
    "-hide_banner", "-i", file, "-map", "0:v:0", "-f", "null", "-",
  ]);
  const stream = /Video: (\w+)[^\n]*?, ([a-z0-9_]+)(?:\([^)]*\))?[^\n]*?, (\d+)x(\d+)/.exec(stderr);
  if (!stream) throw new Error("no image stream");
  const frames = [...stderr.matchAll(/frame=\s*(\d+)/g)].at(-1)?.[1];
  return {
    codec: stream[1],
    alpha: ALPHA.test(stream[2]),
    width: Number(stream[3]),
    frames: Number(frames) || 1,
  };
}

export async function probe(file) {
  try {
    return await probeWithFfprobe(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return probeWithFfmpeg(file);
  }
}
