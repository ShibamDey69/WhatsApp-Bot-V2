import config from "../config.js";
import logger from "./logger.js";
import { openJsonBackend } from "./database-json.js";
import { openMongoBackend } from "./database-mongo.js";
import { openSqliteBackend } from "./database-sqlite.js";

const SAVE_DELAY_MS = 1500;

const BACKENDS = {
  json: openJsonBackend,
  sqlite: openSqliteBackend,
  mongo: openMongoBackend,
  mongodb: openMongoBackend,
};

export function createStore(data, persist) {
  let timer = null;
  let writes = Promise.resolve();

  const flush = () => {
    clearTimeout(timer);
    timer = null;
    writes = writes.catch(() => {}).then(() => persist(data));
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

export async function openDatabase(options = config) {
  const open = BACKENDS[options.dbDriver];

  if (!open) {
    throw new Error(
      `Invalid DB_DRIVER "${options.dbDriver}" — use "json", "sqlite", or "mongodb".`,
    );
  }

  const backend = await open(options);
  const data = await backend.loadState();

  data.allow ??= {};
  data.ban ??= {};
  data.premium ??= {};

  const store = createStore(data, backend.persistState);

  return {
    data,
    users: backend.createUsers(data, store.save),
    save: store.save,
    flush: store.flush,
    close: backend.close,
  };
}
