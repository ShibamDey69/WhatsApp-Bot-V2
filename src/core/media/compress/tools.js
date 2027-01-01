import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import fs from "fs-extra";

const exec = promisify(execFile);
const available = new Map();

export const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg";
export const FFPROBE = process.env.FFPROBE_PATH ?? "ffprobe";

export const run = (file, args, timeout = 120_000) =>
  exec(file, args, { timeout, maxBuffer: 16 * 1024 * 1024 });

export function hasTool(name) {
  if (!available.has(name)) {
    available.set(
      name,
      run(name, ["--version"], 10_000).then(
        () => true,
        (error) => error.code !== "ENOENT",
      ),
    );
  }
  return available.get(name);
}

export async function withDir(task) {
  const dir = await fs.mkdtemp(join(tmpdir(), "compress-"));
  try {
    return await task(dir);
  } finally {
    await fs.remove(dir).catch(() => {});
  }
}

let queue = Promise.resolve();
export const oneAtATime = (task) => {
  const result = queue.then(task);
  queue = result.catch(() => {});
  return result;
};
