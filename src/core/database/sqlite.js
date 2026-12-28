import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

const SCHEMA_VERSION = 2;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id         TEXT PRIMARY KEY,
    name       TEXT,
    uses       INTEGER NOT NULL DEFAULT 0,
    last_used  INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS users_by_name ON users (name COLLATE NOCASE);
  CREATE INDEX IF NOT EXISTS users_by_last_used ON users (last_used DESC);

  CREATE TABLE IF NOT EXISTS trials (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    command TEXT NOT NULL,
    used    INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0),
    PRIMARY KEY (user_id, command)
  );

  CREATE TABLE IF NOT EXISTS premium (
    user_id    TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL,
    granted_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS access (
    id         TEXT PRIMARY KEY,
    status     TEXT NOT NULL CHECK (status IN ('allowed', 'banned')),
    updated_at INTEGER NOT NULL
  );
`;

const sqliteFile = (dbFile) => `${dbFile.replace(/\.json$/i, "")}.sqlite`;

async function loadDriver() {
  try {
    return (await import("node:sqlite")).DatabaseSync;
  } catch {
    try {
      return (await import("bun:sqlite")).Database;
    } catch {
      throw new Error(
        "The sqlite driver needs Bun, or Node.js 23.4+ (Node 22.5+ with --experimental-sqlite).",
      );
    }
  }
}

const hasTable = (db, name) =>
  Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(name),
  );

const isLegacy = (db) =>
  hasTable(db, "state") ||
  (hasTable(db, "users") &&
    db
      .prepare("PRAGMA table_info(users)")
      .all()
      .some((column) => column.name === "trials"));

// Version 1 kept allow/ban/premium as JSON blobs and trials as a JSON column.
function readLegacy(db, file) {
  const parse = (text, label) => {
    try {
      return JSON.parse(text);
    } catch (error) {
      throw new Error(`Corrupt sqlite row "${label}" in ${file}`, {
        cause: error,
      });
    }
  };

  const state = {};
  if (hasTable(db, "state")) {
    for (const { key, value } of db
      .prepare("SELECT key, value FROM state")
      .all()) {
      state[key] = parse(value, key);
    }
  }

  const users = { ...state.users };
  if (hasTable(db, "users")) {
    for (const row of db.prepare("SELECT * FROM users").all()) {
      users[row.id] = {
        name: row.name,
        uses: row.uses,
        lastUsed: row.last_used,
        trials: parse(row.trials, row.id),
      };
    }
  }

  for (const [id, name] of Object.entries(state.names ?? {})) {
    (users[id] ??= {}).name ??= name;
  }

  return { ...state, users };
}

function writeLegacy(db, { users, allow = {}, ban = {}, premium = {} }) {
  const addUser = db.prepare(
    "INSERT INTO users (id, name, uses, last_used, created_at) VALUES (?, ?, ?, ?, ?)",
  );
  const addTrial = db.prepare(
    "INSERT INTO trials (user_id, command, used) VALUES (?, ?, ?)",
  );
  const addPlan = db.prepare(
    "INSERT INTO premium (user_id, expires_at, granted_at) VALUES (?, ?, ?)",
  );
  const addAccess = db.prepare(
    "INSERT OR REPLACE INTO access (id, status, updated_at) VALUES (?, ?, ?)",
  );
  const now = Date.now();

  for (const [id, user] of Object.entries(users)) {
    addUser.run(
      id,
      user.name ?? null,
      user.uses ?? 0,
      user.lastUsed ?? 0,
      user.lastUsed || now,
    );
    for (const [command, used] of Object.entries(user.trials ?? {})) {
      addTrial.run(id, command, used);
    }
  }

  for (const [id, plan] of Object.entries(premium)) {
    addPlan.run(id, plan.expires ?? 0, plan.granted ?? now);
  }

  // Bans are written last so they win over a permission.
  for (const id of Object.keys(allow)) addAccess.run(id, "allowed", now);
  for (const id of Object.keys(ban)) addAccess.run(id, "banned", now);
}

function migrate(db, file) {
  const legacy = isLegacy(db);

  if (legacy) {
    const backup = `${file}.v1.bak`;
    if (!existsSync(backup)) db.prepare("VACUUM INTO ?").run(backup);
  }

  db.exec("BEGIN");
  try {
    const data = legacy ? readLegacy(db, file) : null;
    if (legacy) db.exec("DROP TABLE IF EXISTS users; DROP TABLE IF EXISTS state");
    db.exec(SCHEMA);
    if (data) writeLegacy(db, data);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export async function openSqliteDatabase({ dbFile }) {
  const file = sqliteFile(dbFile);
  const DatabaseSync = await loadDriver();

  await mkdir(dirname(file), { recursive: true });

  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON");
  migrate(db, file);

  const sql = {
    user: db.prepare("SELECT * FROM users WHERE id = ?"),
    trials: db.prepare("SELECT command, used FROM trials WHERE user_id = ?"),
    idsByName: db.prepare(
      "SELECT id FROM users WHERE name = ? COLLATE NOCASE",
    ),
    addUser: db.prepare(
      "INSERT OR IGNORE INTO users (id, created_at) VALUES (?, ?)",
    ),
    setName: db.prepare(
      "INSERT INTO users (id, name, created_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name",
    ),
    recordUse: db.prepare(
      "INSERT INTO users (id, uses, last_used, created_at) VALUES (?, 1, ?, ?) ON CONFLICT(id) DO UPDATE SET uses = users.uses + 1, last_used = excluded.last_used",
    ),
    bumpTrial: db.prepare(
      "INSERT INTO trials (user_id, command, used) VALUES (?, ?, 1) ON CONFLICT(user_id, command) DO UPDATE SET used = trials.used + 1 WHERE trials.used < ?",
    ),
    refundTrial: db.prepare(
      "UPDATE trials SET used = used - 1 WHERE user_id = ? AND command = ? AND used > 0",
    ),
    countUsers: db.prepare("SELECT COUNT(*) AS count FROM users"),
    listUsers: db.prepare(
      "SELECT * FROM users ORDER BY last_used DESC, id LIMIT ? OFFSET ?",
    ),
    access: db.prepare("SELECT status FROM access WHERE id = ?"),
    setAccess: db.prepare(
      "INSERT OR REPLACE INTO access (id, status, updated_at) VALUES (?, ?, ?)",
    ),
    removeAccess: db.prepare("DELETE FROM access WHERE id = ?"),
    listAccess: db.prepare(
      "SELECT id, status FROM access ORDER BY updated_at, id",
    ),
    plan: db.prepare(
      "SELECT expires_at, granted_at FROM premium WHERE user_id = ?",
    ),
    setPlan: db.prepare(
      "INSERT OR REPLACE INTO premium (user_id, expires_at, granted_at) VALUES (?, ?, ?)",
    ),
    removePlan: db.prepare("DELETE FROM premium WHERE user_id = ?"),
    listPlans: db.prepare("SELECT * FROM premium ORDER BY granted_at, user_id"),
  };

  const toUser = (row) =>
    row
      ? {
          id: row.id,
          name: row.name,
          uses: row.uses,
          lastUsed: row.last_used,
          createdAt: row.created_at,
          trials: Object.fromEntries(
            sql.trials.all(row.id).map(({ command, used }) => [command, used]),
          ),
        }
      : null;

  const toPlan = (row) =>
    row ? { expiresAt: row.expires_at, grantedAt: row.granted_at } : null;

  return {
    users: {
      get: async (id) => toUser(sql.user.get(id)),
      name: async (id) => sql.user.get(id)?.name ?? null,
      idsByName: async (name) => sql.idsByName.all(name).map((row) => row.id),
      async setName(id, name) {
        sql.setName.run(id, name, Date.now());
      },
      async recordUse(id) {
        const now = Date.now();
        sql.recordUse.run(id, now, now);
        return toUser(sql.user.get(id));
      },
      async bumpTrial(id, command, limit) {
        if (limit <= 0) return false;
        sql.addUser.run(id, Date.now());
        return sql.bumpTrial.run(id, command, limit).changes > 0;
      },
      async refundTrial(id, command) {
        sql.refundTrial.run(id, command);
      },
      count: async () => sql.countUsers.get().count,
      list: async (page, size) =>
        sql.listUsers.all(size, (page - 1) * size).map(toUser),
    },

    access: {
      get: async (id) => sql.access.get(id)?.status ?? null,
      async set(id, status) {
        sql.setAccess.run(id, status, Date.now());
      },
      async remove(id) {
        sql.removeAccess.run(id);
      },
      list: async () =>
        sql.listAccess.all().map(({ id, status }) => ({ id, status })),
    },

    premium: {
      get: async (id) => toPlan(sql.plan.get(id)),
      async set(id, { expiresAt, grantedAt }) {
        sql.setPlan.run(id, expiresAt, grantedAt);
      },
      async remove(id) {
        sql.removePlan.run(id);
      },
      list: async () =>
        sql.listPlans.all().map((row) => ({ id: row.user_id, ...toPlan(row) })),
    },

    async close() {
      db.close();
    },
  };
}
