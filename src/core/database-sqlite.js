import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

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

export async function openSqliteBackend({ dbFile }) {
  const file = sqliteFile(dbFile);
  const DatabaseSync = await loadDriver();

  await mkdir(dirname(file), { recursive: true });

  const db = new DatabaseSync(file);

  db.prepare(
    "CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  ).run();
  db.prepare(
    "CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, uses INTEGER NOT NULL DEFAULT 0, last_used INTEGER NOT NULL DEFAULT 0, trials TEXT NOT NULL DEFAULT '{}', name TEXT)",
  ).run();

  const selectState = db.prepare("SELECT key, value FROM state");
  const upsertState = db.prepare(
    "INSERT OR REPLACE INTO state (key, value) VALUES (?, ?)",
  );
  const deleteLegacyState = db.prepare(
    "DELETE FROM state WHERE key IN ('users', 'names')",
  );
  const insertLegacyUser = db.prepare(
    "INSERT INTO users (id, uses, last_used, trials, name) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
  );

  const selectUser = db.prepare(
    "SELECT id, uses, last_used, trials, name FROM users WHERE id = ?",
  );
  const countUsers = db.prepare("SELECT COUNT(*) AS count FROM users");
  const listUsers = db.prepare(
    "SELECT id, uses, last_used, trials, name FROM users ORDER BY last_used DESC, id LIMIT ? OFFSET ?",
  );
  const upsertName = db.prepare(
    "INSERT INTO users (id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name",
  );
  const bumpUses = db.prepare(
    "INSERT INTO users (id, uses, last_used) VALUES (?, 1, ?) ON CONFLICT(id) DO UPDATE SET uses = users.uses + 1, last_used = excluded.last_used",
  );
  const setTrials = db.prepare("UPDATE users SET trials = ? WHERE id = ?");

  const toUser = (row) =>
    row && {
      id: row.id,
      uses: row.uses,
      lastUsed: row.last_used,
      trials: JSON.parse(row.trials),
      name: row.name ?? null,
    };

  return {
    async loadState() {
      const data = {};
      let legacyUsers = null;
      let legacyNames = null;

      for (const { key, value } of selectState.all()) {
        if (key === "__proto__") continue;

        let parsed;
        try {
          parsed = JSON.parse(value);
        } catch (error) {
          throw new Error(`Corrupt sqlite row "${key}" in ${file}`, {
            cause: error,
          });
        }

        if (key === "users") legacyUsers = parsed;
        else if (key === "names") legacyNames = parsed;
        else data[key] = parsed;
      }

      if (legacyUsers || legacyNames) {
        const records = legacyUsers ?? {};

        for (const [id, name] of Object.entries(legacyNames ?? {})) {
          (records[id] ??= { uses: 0, lastUsed: 0 }).name ??= name;
        }

        for (const [id, record] of Object.entries(records)) {
          insertLegacyUser.run(
            id,
            record.uses ?? 0,
            record.lastUsed ?? 0,
            JSON.stringify(record.trials ?? {}),
            record.name ?? null,
          );
        }

        deleteLegacyState.run();
      }

      return data;
    },

    async persistState(data) {
      db.prepare("BEGIN").run();
      try {
        for (const [key, value] of Object.entries(data)) {
          upsertState.run(key, JSON.stringify(value));
        }
        db.prepare("COMMIT").run();
      } catch (error) {
        db.prepare("ROLLBACK").run();
        throw error;
      }
    },

    createUsers() {
      return {
        async get(id) {
          return toUser(selectUser.get(id)) ?? null;
        },

        async name(id) {
          return selectUser.get(id)?.name ?? null;
        },

        async setName(id, name) {
          upsertName.run(id, name);
        },

        async recordUse(id) {
          bumpUses.run(id, Date.now());
          return toUser(selectUser.get(id));
        },

        async bumpTrial(id, key, limit) {
          const user = toUser(selectUser.get(id));
          const used = user?.trials?.[key] ?? 0;
          if (used >= limit) return false;
          setTrials.run(
            JSON.stringify({ ...(user?.trials ?? {}), [key]: used + 1 }),
            id,
          );
          return true;
        },

        async refundTrial(id, key) {
          const user = toUser(selectUser.get(id));
          const used = user?.trials?.[key] ?? 0;
          if (!used) return;
          setTrials.run(
            JSON.stringify({ ...user.trials, [key]: used - 1 }),
            id,
          );
        },

        async count() {
          return countUsers.get().count;
        },

        async list(page, size) {
          return {
            users: listUsers.all(size, (page - 1) * size).map(toUser),
            total: countUsers.get().count,
          };
        },
      };
    },

    async close() {
      db.close();
    },
  };
}
