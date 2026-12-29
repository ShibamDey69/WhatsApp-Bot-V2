import os from "node:os";
import { Worker } from "node:worker_threads";
import { CommandError } from "../utils/errors.js";

const WORKER_ENTRY = new URL("./worker-entry.js", import.meta.url);

const restoreBuffers = (value) => {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);

  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      value[key] = restoreBuffers(item);
    }
  }

  return value;
};

const toError = ({ expose, hasCause, message, detail }) => {
  if (!expose) return new Error(detail);
  return new CommandError(
    message,
    hasCause ? { cause: new Error(detail) } : undefined,
  );
};

export class WorkerPool {
  #idle = [];
  #queue = [];
  #count = 0;
  #size;

  constructor(size = Math.max(1, os.availableParallelism() - 1)) {
    this.#size = size;
  }

  run(job) {
    return new Promise((resolve, reject) => {
      this.#queue.push({ job, resolve, reject });
      this.#dispatch();
    });
  }

  #dispatch() {
    while (this.#queue.length) {
      let worker = this.#idle.pop();

      if (!worker) {
        if (this.#count >= this.#size) return;
        worker = new Worker(WORKER_ENTRY);
        this.#count++;
      }

      this.#execute(worker, this.#queue.shift());
    }
  }

  #execute(worker, { job, resolve, reject }) {
    const { sock, db, ...context } = job;
    const targets = { sock, db };

    const finish = (error) => {
      worker.off("message", onMessage);
      worker.off("error", onFailure);
      worker.off("exit", onExit);

      if (error) {
        this.#count--;
        worker.terminate();
        reject(error);
      } else {
        this.#idle.push(worker);
        resolve();
      }

      this.#dispatch();
    };

    const onFailure = (error) => finish(error);
    const onExit = (code) =>
      finish(new Error(`Worker exited unexpectedly with code ${code}`));

    const onMessage = async (message) => {
      if (message.type === "done") return finish();
      if (message.type === "error") return finish(toError(message));
      if (message.type !== "call") return;

      try {
        const { target, path, args, id } = message;
        const owner = path
          .slice(0, -1)
          .reduce((object, key) => object[key], targets[target]);
        const result = await owner[path.at(-1)](...restoreBuffers(args));
        worker.postMessage({ type: "result", id, ok: true, result });
      } catch (error) {
        worker.postMessage({
          type: "result",
          id: message.id,
          ok: false,
          error: error?.message ?? String(error),
        });
      }
    };

    worker.on("message", onMessage);
    worker.on("error", onFailure);
    worker.on("exit", onExit);
    worker.postMessage({ type: "job", ctx: context });
  }
}
