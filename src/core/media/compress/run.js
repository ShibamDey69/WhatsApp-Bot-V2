import { fork } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fs from "fs-extra";
import logger from "../../utils/logger.js";
import { CommandError } from "../../utils/errors.js";
import { oneAtATime } from "./tools.js";

const WORKER = new URL("./worker.js", import.meta.url);
const TIMEOUT_MS = 6 * 60_000;

function runWorker(message) {
  return new Promise((resolve, reject) => {
    const child = fork(WORKER, { stdio: ["ignore", "ignore", "ignore", "ipc"] });
    const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT_MS);
    let reply;

    child.on("message", (value) => (reply = value));
    child.on("error", reject);
    child.on("exit", () => {
      clearTimeout(timer);
      if (reply) resolve(reply);
      else reject(new CommandError("That file is too heavy or slow to compress here."));
    });
    child.send(message);
  });
}

export const compressFile = (input, name, target) =>
  oneAtATime(async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), "compress-out-"));
    const output = join(dir, "result");
    const cleanup = () => fs.remove(dir).catch(() => {});

    try {
      const reply = await runWorker({ input, output, name, target });
      if (reply.error) {
        if (reply.user) throw new CommandError(reply.error);
        throw new CommandError("Couldn't compress that file.", { cause: new Error(reply.cause ?? reply.error) });
      }
      if (reply.causes.length) logger.debug({ causes: reply.causes }, "compress fallbacks used");
      return { ...reply, path: output, size: (await fs.stat(output)).size, cleanup };
    } catch (error) {
      await cleanup();
      throw error;
    }
  });
