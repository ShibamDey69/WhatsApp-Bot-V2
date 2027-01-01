import { dirname, join } from "node:path";
import fs from "fs-extra";
import config from "../../config.js";

const FILE = join(dirname(config.dbFile), "call-links.json");

let cache;
let writes = Promise.resolve();

async function load() {
  cache ??= await fs.readJson(FILE).catch(() => ({}));
  return cache;
}

const save = () => {
  writes = writes
    .then(() => fs.outputJson(FILE, cache))
    .catch(() => {});
  return writes;
};

export const getLink = async (chat) => (await load())[chat];

export async function setLink(chat, url) {
  (await load())[chat] = url;
  return save();
}

export async function removeLink(chat) {
  if (!(await load())[chat]) return;
  delete cache[chat];
  return save();
}
