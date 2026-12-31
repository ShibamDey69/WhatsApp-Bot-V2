import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { CommandError } from "../utils/errors.js";

const run = promisify(execFile);

export const OGG_MIME = "audio/ogg; codecs=opus";

export async function toOgg(input) {
  const output = `${input}.ogg`;
  try {
    await run(process.env.FFMPEG_PATH ?? "ffmpeg", [
      "-y", "-loglevel", "error", "-i", input, "-vn", "-c:a", "libopus", "-b:a", "64k", "-f", "ogg", output,
    ]);
    return output;
  } catch (error) {
    if (/matches no streams|does not contain any stream/i.test(error.stderr ?? ""))
      throw new CommandError("This video has no sound.");
    throw error;
  }
}
