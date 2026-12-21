import { parentPort } from "node:worker_threads";
import { CommandError } from "./errors.js";

const pending = new Map();
let requestId = 0;

const createRemote = (target, statics, path = []) =>
  new Proxy(() => {}, {
    get: (_, key) => {
      if (key === "then" || typeof key === "symbol") return undefined;
      if (!path.length && key in statics) return statics[key];
      return createRemote(target, statics, [...path, key]);
    },
    apply: (_, __, args) =>
      new Promise((resolve, reject) => {
        const id = ++requestId;
        pending.set(id, { resolve, reject });
        parentPort.postMessage({ type: "call", id, target, path, args });
      }),
  });

async function runCommand({
  file,
  name,
  userId,
  sockUser,
  data,
  commands,
  ...context
}) {
  const { default: exported } = await import(file);
  const command = [].concat(exported).find((item) => item.name === name);

  if (!command) throw new Error(`Command "${name}" not found in ${file}`);

  const sock = createRemote("sock", { user: sockUser });
  const db = createRemote("db", { data });
  const reply = (text) =>
    sock.sendMessage(context.chat, { text }, { quoted: context.message });

  await command.run({
    ...context,
    sock,
    db,
    reply,
    commands: new Map(commands),
    user: data.users[userId],
  });
}

const describeError = (error) => ({
  type: "error",
  expose: error instanceof CommandError,
  hasCause: Boolean(error?.cause),
  message: error?.message ?? String(error),
  detail: [error?.stack ?? String(error), error?.cause?.stack]
    .filter(Boolean)
    .join("\nCaused by: "),
});

parentPort.on("message", async (message) => {
  if (message.type === "result") {
    const request = pending.get(message.id);
    pending.delete(message.id);

    if (message.ok) request?.resolve(message.result);
    else request?.reject(new Error(message.error));
    return;
  }

  try {
    await runCommand(message.ctx);
    parentPort.postMessage({ type: "done" });
  } catch (error) {
    parentPort.postMessage(describeError(error));
  }
});
