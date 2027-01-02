import { randomUUID } from "node:crypto";
import fs from "fs-extra";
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

  CREATE TABLE IF NOT EXISTS monitors (
    id                 TEXT PRIMARY KEY,
    owner_id           TEXT NOT NULL,
    chat               TEXT NOT NULL,
    url                TEXT NOT NULL,
    method             TEXT NOT NULL DEFAULT 'GET',
    interval_ms        INTEGER NOT NULL,
    alert_slow         INTEGER NOT NULL DEFAULT 0,
    slow_threshold_ms  INTEGER NOT NULL DEFAULT 5000,
    notify_every       INTEGER NOT NULL DEFAULT 0,
    username           TEXT,
    password           TEXT,
    email              TEXT,
    number             TEXT,
    status             TEXT,
    last_code          INTEGER,
    slow_now           INTEGER NOT NULL DEFAULT 0,
    last_checked_at    INTEGER NOT NULL DEFAULT 0,
    last_changed_at    INTEGER,
    created_at         INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS monitors_by_owner ON monitors (owner_id);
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
    if (!fs.existsSync(backup)) db.prepare("VACUUM INTO ?").run(backup);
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

  await fs.ensureDir(dirname(file));

  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON");
  migrate(db, file);

  const sql = {
    user: db.prepare("SELECT * FROM users WHERE id = ?"),
    trials: db.prepare("SELECT command, used FROM trials WHERE user_id = ?"),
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
    insertMonitor: db.prepare(
      "INSERT INTO monitors (id, owner_id, chat, url, method, interval_ms, alert_slow, slow_threshold_ms, notify_every, last_checked_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ),
    monitor: db.prepare("SELECT * FROM monitors WHERE id = ?"),
    monitorsByOwner: db.prepare(
      "SELECT * FROM monitors WHERE owner_id = ? ORDER BY created_at",
    ),
    countMonitorsByOwner: db.prepare(
      "SELECT COUNT(*) AS count FROM monitors WHERE owner_id = ?",
    ),
    countMonitors: db.prepare("SELECT COUNT(*) AS count FROM monitors"),
    dueMonitors: db.prepare(
      "SELECT * FROM monitors WHERE last_checked_at + interval_ms <= ?",
    ),
    removeMonitor: db.prepare("DELETE FROM monitors WHERE id = ?"),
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

  const toMonitor = (row) =>
    row ? {
      id: row.id,
      ownerId: row.owner_id,
      chat: row.chat,
      url: row.url,
      method: row.method,
      intervalMs: row.interval_ms,
      alertSlow: Boolean(row.alert_slow),
      slowThresholdMs: row.slow_threshold_ms,
      notifyEvery: Boolean(row.notify_every),
      username: row.username,
      password: row.password,
      email: row.email,
      number: row.number,
      status: row.status,
      lastCode: row.last_code,
      slowNow: Boolean(row.slow_now),
      lastCheckedAt: row.last_checked_at,
      lastChangedAt: row.last_changed_at,
      createdAt: row.created_at,
    } : null;

  // camelCase patch key -> (sqlite column, value transform)
  const MONITOR_COLUMNS = {
    url: ["url", (v) => v],
    method: ["method", (v) => v],
    intervalMs: ["interval_ms", (v) => v],
    alertSlow: ["alert_slow", (v) => (v ? 1 : 0)],
    slowThresholdMs: ["slow_threshold_ms", (v) => v],
    notifyEvery: ["notify_every", (v) => (v ? 1 : 0)],
    username: ["username", (v) => v],
    password: ["password", (v) => v],
    email: ["email", (v) => v],
    number: ["number", (v) => v],
    status: ["status", (v) => v],
    lastCode: ["last_code", (v) => v],
    slowNow: ["slow_now", (v) => (v ? 1 : 0)],
    lastCheckedAt: ["last_checked_at", (v) => v],
    lastChangedAt: ["last_changed_at", (v) => v],
  };

  function updateMonitor(id, patch) {
    const keys = Object.keys(patch).filter((key) => key in MONITOR_COLUMNS);
    if (!keys.length) return;

    const assignments = keys.map((key) => `${MONITOR_COLUMNS[key][0]} = ?`);
    const values = keys.map((key) => MONITOR_COLUMNS[key][1](patch[key]));
    db.prepare(`UPDATE monitors SET ${assignments.join(", ")} WHERE id = ?`).run(
      ...values,
      id,
    );
  }

  return {
    users: {
      get: async (id) => toUser(sql.user.get(id)),
      name: async (id) => sql.user.get(id)?.name ?? null,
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

    monitors: {
      async add(monitor) {
        const id = randomUUID().slice(0, 8);
        sql.insertMonitor.run(
          id,
          monitor.ownerId,
          monitor.chat,
          monitor.url,
          monitor.method,
          monitor.intervalMs,
          monitor.alertSlow ? 1 : 0,
          monitor.slowThresholdMs,
          monitor.notifyEvery ? 1 : 0,
          0,
          Date.now(),
        );
        return id;
      },
      get: async (id) => toMonitor(sql.monitor.get(id)),
      async update(id, patch) {
        updateMonitor(id, patch);
      },
      async remove(id) {
        sql.removeMonitor.run(id);
      },
      listByOwner: async (ownerId) =>
        sql.monitorsByOwner.all(ownerId).map(toMonitor),
      countByOwner: async (ownerId) =>
        sql.countMonitorsByOwner.get(ownerId).count,
      count: async () => sql.countMonitors.get().count,
      due: async (now) => sql.dueMonitors.all(now).map(toMonitor),
    },

    async close() {
      db.close();
    },
  };
}
