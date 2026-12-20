import { Worker } from "node:worker_threads";
import os from "node:os";

const ENTRY = new URL("./worker-entry.js", import.meta.url);

const fix = (v) =>
  v instanceof Uint8Array && !Buffer.isBuffer(v)
    ? Buffer.from(v)
    : v && typeof v === "object"
      ? Object.assign(v, Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fix(x)])))
      : v;

export class WorkerPool {
  idle = [];
  queue = [];
  count = 0;

  constructor(size = Math.max(1, os.availableParallelism() - 1)) {
    this.size = size;
  }

  run(job) {
    return new Promise((resolve, reject) => {
      this.queue.push({ job, resolve, reject });
      this.#next();
    });
  }

  #next() {
    while (this.queue.length) {
      let worker = this.idle.pop();
      if (!worker) {
        if (this.count >= this.size) return;
        worker = new Worker(ENTRY);
        this.count++;
      }
      this.#exec(worker, this.queue.shift());
    }
  }

  #exec(worker, { job, resolve, reject }) {
    const { sock, db, ...ctx } = job;
    const targets = { sock, db };

    const finish = (err) => {
      worker.off("message", onMessage);
      worker.off("error", onFail);
      worker.off("exit", onFail);
      if (err) {
        this.count--;
        worker.terminate();
        reject(err instanceof Error ? err : new Error(String(err)));
      } else {
        this.idle.push(worker);
        resolve();
      }
      this.#next();
    };

    const onFail = (err) => finish(err ?? new Error("Worker exited"));

    const onMessage = async (m) => {
      if (m.type === "done") return finish();
      if (m.type === "error") return finish(m.error);
      try {
        const parent = m.path.slice(0, -1).reduce((o, k) => o[k], targets[m.target]);
        const result = await parent[m.path.at(-1)](...fix(m.args));
        worker.postMessage({ type: "result", id: m.id, ok: true, result });
      } catch (e) {
        worker.postMessage({ type: "result", id: m.id, ok: false, error: e?.message ?? String(e) });
      }
    };

    worker.on("message", onMessage);
    worker.on("error", onFail);
    worker.on("exit", onFail);
    worker.postMessage({ type: "job", ctx });
  }
}
