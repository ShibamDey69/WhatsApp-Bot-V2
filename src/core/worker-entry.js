import { parentPort } from "node:worker_threads";

const pending = new Map();
let seq = 0;

const remote = (target, statics, path = []) =>
  new Proxy(() => {}, {
    get: (_, k) =>
      k === "then" || typeof k === "symbol"
        ? undefined
        : !path.length && k in statics
          ? statics[k]
          : remote(target, statics, [...path, k]),
    apply: (_, __, args) =>
      new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        parentPort.postMessage({ type: "call", id, target, path, args });
      }),
  });

async function run({ file, name, userId, sockUser, data, commands, ...ctx }) {
  const command = [].concat((await import(file)).default).find((c) => c.name === name);
  const sock = remote("sock", { user: sockUser });
  const db = remote("db", { data });
  const reply = (text) => sock.sendMessage(ctx.chat, { text }, { quoted: ctx.message });

  await command.run({
    ...ctx,
    sock,
    db,
    reply,
    commands: new Map(commands),
    user: data.users[userId],
  });
}

parentPort.on("message", async (m) => {
  if (m.type === "result") {
    const p = pending.get(m.id);
    pending.delete(m.id);
    return m.ok ? p?.resolve(m.result) : p?.reject(new Error(m.error));
  }
  try {
    await run(m.ctx);
    parentPort.postMessage({ type: "done" });
  } catch (e) {
    parentPort.postMessage({ type: "error", error: e?.stack ?? String(e) });
  }
});
