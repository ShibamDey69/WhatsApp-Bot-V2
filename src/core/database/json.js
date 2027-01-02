import { randomUUID } from "node:crypto";
import fs from "fs-extra";
import { dirname } from "node:path";
import logger from "../utils/logger.js";

const SCHEMA_VERSION = 2;
const SAVE_DELAY_MS = 1500;

async function readData(file) {
  let content;

  try {
    content = await fs.readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }

  try {
    return JSON.parse(content);
  } catch (error) {
    throw new Error(`Database file is corrupt: ${file}`, { cause: error });
  }
}

const emptyData = () => ({
  version: SCHEMA_VERSION,
  users: {},
  access: {},
  premium: {},
  monitors: {},
});

// Version 1 used separate allow/ban maps and, earlier still, a names map.
function upgrade({ users = {}, names = {}, allow = {}, ban = {}, premium = {} }) {
  const data = emptyData();
  const now = Date.now();
  const records = { ...users };

  for (const [id, name] of Object.entries(names)) {
    records[id] = { ...records[id], name: records[id]?.name ?? name };
  }

  for (const [id, user] of Object.entries(records)) {
    data.users[id] = {
      name: user.name ?? null,
      uses: user.uses ?? 0,
      lastUsed: user.lastUsed ?? 0,
      createdAt: user.lastUsed || now,
      trials: user.trials ?? {},
    };
  }

  for (const [id, plan] of Object.entries(premium)) {
    data.premium[id] = {
      expiresAt: plan.expires ?? 0,
      grantedAt: plan.granted ?? now,
    };
  }

  for (const id of Object.keys(allow)) {
    data.access[id] = { status: "allowed", updatedAt: now };
  }
  for (const id of Object.keys(ban)) {
    data.access[id] = { status: "banned", updatedAt: now };
  }

  return data;
}

export async function openJsonDatabase({ dbFile }) {
  await fs.ensureDir(dirname(dbFile));

  const stored = await readData(dbFile);
  const legacy = stored !== null && stored.version !== SCHEMA_VERSION;
  if (legacy) await fs.copyFile(dbFile, `${dbFile}.v1.bak`);

  const data = legacy ? upgrade(stored) : (stored ?? emptyData());
  data.monitors ??= {};

  let timer = null;
  let writes = Promise.resolve();

  const flush = () => {
    clearTimeout(timer);
    timer = null;
    writes = writes
      .catch(() => {})
      .then(async () => {
        await fs.writeFile(`${dbFile}.tmp`, JSON.stringify(data, null, 2));
        await fs.rename(`${dbFile}.tmp`, dbFile);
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

  if (legacy) await flush();

  const { users, access, premium, monitors } = data;

  const ensureUser = (id) =>
    (users[id] ??= {
      name: null,
      uses: 0,
      lastUsed: 0,
      createdAt: Date.now(),
      trials: {},
    });

  const toUser = (id) =>
    users[id]
      ? { id, ...users[id], trials: { ...users[id].trials } }
      : null;

  return {
    users: {
      get: async (id) => toUser(id),
      name: async (id) => users[id]?.name ?? null,
      async setName(id, name) {
        ensureUser(id).name = name;
        save();
      },
      async recordUse(id) {
        const user = ensureUser(id);
        user.uses += 1;
        user.lastUsed = Date.now();
        save();
        return toUser(id);
      },
      async bumpTrial(id, command, limit) {
        const { trials } = ensureUser(id);
        const used = trials[command] ?? 0;
        if (used >= limit) return false;
        trials[command] = used + 1;
        save();
        return true;
      },
      async refundTrial(id, command) {
        const trials = users[id]?.trials;
        if (!trials?.[command]) return;
        trials[command] -= 1;
        save();
      },
      count: async () => Object.keys(users).length,
      list: async (page, size) =>
        Object.keys(users)
          .sort((a, b) => users[b].lastUsed - users[a].lastUsed)
          .slice((page - 1) * size, page * size)
          .map(toUser),
    },

    access: {
      get: async (id) => access[id]?.status ?? null,
      async set(id, status) {
        access[id] = { status, updatedAt: Date.now() };
        save();
      },
      async remove(id) {
        delete access[id];
        save();
      },
      list: async () =>
        Object.entries(access).map(([id, { status }]) => ({ id, status })),
    },

    premium: {
      get: async (id) => (premium[id] ? { ...premium[id] } : null),
      async set(id, { expiresAt, grantedAt }) {
        premium[id] = { expiresAt, grantedAt };
        save();
      },
      async remove(id) {
        delete premium[id];
        save();
      },
      list: async () =>
        Object.entries(premium).map(([id, plan]) => ({ id, ...plan })),
    },

    monitors: {
      async add(monitor) {
        const id = randomUUID().slice(0, 8);
        monitors[id] = {
          ...monitor,
          status: null,
          lastCode: null,
          slowNow: false,
          lastCheckedAt: 0,
          lastChangedAt: null,
          createdAt: Date.now(),
        };
        save();
        return id;
      },
      get: async (id) => (monitors[id] ? { id, ...monitors[id] } : null),
      async update(id, patch) {
        if (!monitors[id]) return;
        Object.assign(monitors[id], patch);
        save();
      },
      async remove(id) {
        delete monitors[id];
        save();
      },
      listByOwner: async (ownerId) =>
        Object.entries(monitors)
          .filter(([, monitor]) => monitor.ownerId === ownerId)
          .map(([id, monitor]) => ({ id, ...monitor })),
      countByOwner: async (ownerId) =>
        Object.values(monitors).filter((monitor) => monitor.ownerId === ownerId)
          .length,
      count: async () => Object.keys(monitors).length,
      due: async (now) =>
        Object.entries(monitors)
          .filter(
            ([, monitor]) => monitor.lastCheckedAt + monitor.intervalMs <= now,
          )
          .map(([id, monitor]) => ({ id, ...monitor })),
    },

    close: flush,
  };
}
