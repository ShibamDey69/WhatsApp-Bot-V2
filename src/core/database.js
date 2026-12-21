import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import logger from "./logger.js";

const SAVE_DELAY_MS = 1500;

async function readData(file) {
  let content;

  try {
    content = await readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }

  try {
    return JSON.parse(content);
  } catch (error) {
    throw new Error(`Database file is corrupt: ${file}`, { cause: error });
  }
}

export async function openDatabase(file) {
  await mkdir(dirname(file), { recursive: true });

  const data = await readData(file);
  data.users ??= {};
  data.allow ??= {};
  data.ban ??= {};
  data.names ??= {};

  let timer = null;
  let writes = Promise.resolve();

  const flush = () => {
    clearTimeout(timer);
    timer = null;
    writes = writes
      .catch(() => {})
      .then(async () => {
        await writeFile(`${file}.tmp`, JSON.stringify(data));
        await rename(`${file}.tmp`, file);
      });
    return writes;
  };

  const save = () => {
    timer ??= setTimeout(() => {
      flush().catch((error) =>
        logger.error({ err: error }, "database write failed"),
      );
    }, SAVE_DELAY_MS).unref();
  };

  return { data, save, flush };
}
