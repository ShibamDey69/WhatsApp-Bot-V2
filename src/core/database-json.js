import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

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

function migrateNames(data) {
  data.users ??= {};
  if (!data.names) return data;

  for (const [id, name] of Object.entries(data.names)) {
    const user = (data.users[id] ??= { uses: 0, lastUsed: 0 });
    user.name ??= name;
  }

  delete data.names;
  return data;
}

export function openJsonBackend({ dbFile }) {
  return {
    async loadState() {
      await mkdir(dirname(dbFile), { recursive: true });
      return migrateNames(await readData(dbFile));
    },

    async persistState(data) {
      await writeFile(`${dbFile}.tmp`, JSON.stringify(data, null, 2));
      await rename(`${dbFile}.tmp`, dbFile);
    },

    createUsers(data, save) {
      const users = data.users;

      return {
        async get(id) {
          return users[id] ?? null;
        },

        async name(id) {
          return users[id]?.name ?? null;
        },

        async setName(id, name) {
          const user = (users[id] ??= { uses: 0, lastUsed: 0 });
          user.name = name;
          save();
        },

        async recordUse(id) {
          const user = (users[id] ??= { uses: 0, lastUsed: 0 });
          user.uses += 1;
          user.lastUsed = Date.now();
          save();
          return user;
        },

        async bumpTrial(id, key, limit) {
          const user = (users[id] ??= { uses: 0, lastUsed: 0 });
          const used = user.trials?.[key] ?? 0;
          if (used >= limit) return false;
          (user.trials ??= {})[key] = used + 1;
          save();
          return true;
        },

        async refundTrial(id, key) {
          const trials = users[id]?.trials;
          if (!trials?.[key]) return;
          trials[key] -= 1;
          save();
        },

        async count() {
          return Object.keys(users).length;
        },

        async list(page, size) {
          const all = Object.entries(users)
            .map(([id, user]) => ({ id, ...user }))
            .sort((a, b) => b.lastUsed - a.lastUsed);

          return {
            users: all.slice((page - 1) * size, page * size),
            total: all.length,
          };
        },
      };
    },
  };
}
