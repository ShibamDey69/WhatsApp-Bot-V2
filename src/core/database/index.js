import config from "../../config.js";
import { openJsonDatabase } from "./json.js";
import { openMongoDatabase } from "./mongo.js";
import { openSqliteDatabase } from "./sqlite.js";

const DRIVERS = {
  json: openJsonDatabase,
  sqlite: openSqliteDatabase,
  mongo: openMongoDatabase,
  mongodb: openMongoDatabase,
};

/**
 * Every driver returns the same asynchronous interface:
 *
 *   users     get, name, setName, recordUse, bumpTrial, refundTrial, count, list
 *   access    get, set, remove, list       status is "allowed" or "banned"
 *   premium   get, set, remove, list       plan is { expiresAt, grantedAt }, expiresAt 0 = lifetime
 *   monitors  add, get, update, remove, listByOwner, countByOwner, count, due
 *   close
 */
export async function openDatabase(options = config) {
  const open = DRIVERS[options.dbDriver];

  if (!open) {
    throw new Error(
      `Invalid DB_DRIVER "${options.dbDriver}" — use "json", "sqlite", or "mongodb".`,
    );
  }

  return open(options);
}
