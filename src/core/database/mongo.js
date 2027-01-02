const toUser = (doc) =>
  doc
    ? {
        id: doc._id,
        name: doc.name ?? null,
        uses: doc.uses ?? 0,
        lastUsed: doc.lastUsed ?? 0,
        createdAt: doc.createdAt ?? 0,
        trials: doc.trials ?? {},
      }
    : null;

const toPlan = (doc) =>
  doc ? { expiresAt: doc.expiresAt, grantedAt: doc.grantedAt } : null;

const toMonitor = (doc) =>
  doc ? {
    id: doc._id,
    ownerId: doc.ownerId,
    chat: doc.chat,
    url: doc.url,
    method: doc.method,
    intervalMs: doc.intervalMs,
    alertSlow: doc.alertSlow ?? false,
    slowThresholdMs: doc.slowThresholdMs,
    notifyEvery: doc.notifyEvery ?? false,
    username: doc.username ?? null,
    password: doc.password ?? null,
    email: doc.email ?? null,
    number: doc.number ?? null,
    status: doc.status ?? null,
    lastCode: doc.lastCode ?? null,
    slowNow: doc.slowNow ?? false,
    lastCheckedAt: doc.lastCheckedAt ?? 0,
    lastChangedAt: doc.lastChangedAt ?? null,
    createdAt: doc.createdAt ?? 0,
  } : null;

const insertIfMissing = (id, fields) => ({
  updateOne: {
    filter: { _id: id },
    update: { $setOnInsert: fields },
    upsert: true,
  },
});

// Version 1 kept allow/ban/premium as blobs in a "state" collection. Inserts
// never overwrite, so an interrupted migration is safe to run again.
async function migrate(database) {
  const state = database.collection("state");
  const legacy = {};

  for await (const { _id, value } of state.find({})) legacy[_id] = value ?? {};
  if (!Object.keys(legacy).length) return;

  const now = Date.now();
  const names = legacy.names ?? {};
  const records = { ...legacy.users };
  for (const id of Object.keys(names)) records[id] ??= {};

  const write = async (collection, operations) => {
    if (operations.length) {
      await database.collection(collection).bulkWrite(operations);
    }
  };

  await write(
    "users",
    Object.entries(records).map(([id, user]) =>
      insertIfMissing(id, {
        name: user.name ?? names[id] ?? null,
        uses: user.uses ?? 0,
        lastUsed: user.lastUsed ?? 0,
        createdAt: user.lastUsed || now,
        trials: user.trials ?? {},
      }),
    ),
  );
  await write(
    "premium",
    Object.entries(legacy.premium ?? {}).map(([id, plan]) =>
      insertIfMissing(id, {
        expiresAt: plan.expires ?? 0,
        grantedAt: plan.granted ?? now,
      }),
    ),
  );

  const statuses = {};
  for (const id of Object.keys(legacy.allow ?? {})) statuses[id] = "allowed";
  for (const id of Object.keys(legacy.ban ?? {})) statuses[id] = "banned";
  await write(
    "access",
    Object.entries(statuses).map(([id, status]) =>
      insertIfMissing(id, { status, updatedAt: now }),
    ),
  );

  // Kept as a backup rather than deleted.
  await state.rename(`state_v1_${now}`);
}

import { randomUUID } from "node:crypto";

export async function openMongoDatabase(
  { mongoUrl, mongoDb },
  mongodbModule,
) {
  if (!mongoUrl) {
    throw new Error("MONGO_URL is required when DB_DRIVER is mongodb.");
  }

  const mongodb = mongodbModule ?? (await import("mongodb"));

  const client = new mongodb.MongoClient(mongoUrl);
  await client.connect();
  const database = client.db(mongoDb);
  await migrate(database);

  const users = database.collection("users");
  const access = database.collection("access");
  const premium = database.collection("premium");
  const monitors = database.collection("monitors");

  await users.createIndex({ lastUsed: -1 });
  await monitors.createIndex({ ownerId: 1 });

  const newUser = () => ({ createdAt: Date.now() });

  return {
    users: {
      get: async (id) => toUser(await users.findOne({ _id: id })),
      async name(id) {
        const doc = await users.findOne(
          { _id: id },
          { projection: { name: 1 } },
        );
        return doc?.name ?? null;
      },
      async setName(id, name) {
        await users.updateOne(
          { _id: id },
          {
            $set: { name },
            $setOnInsert: { ...newUser(), uses: 0, lastUsed: 0, trials: {} },
          },
          { upsert: true },
        );
      },
      async recordUse(id) {
        return toUser(
          await users.findOneAndUpdate(
            { _id: id },
            {
              $inc: { uses: 1 },
              $set: { lastUsed: Date.now() },
              $setOnInsert: { ...newUser(), trials: {} },
            },
            { upsert: true, returnDocument: "after" },
          ),
        );
      },
      async bumpTrial(id, command, limit) {
        if (limit <= 0) return false;
        const { modifiedCount } = await users.updateOne(
          { _id: id, [`trials.${command}`]: { $not: { $gte: limit } } },
          { $inc: { [`trials.${command}`]: 1 } },
        );
        return modifiedCount === 1;
      },
      async refundTrial(id, command) {
        await users.updateOne(
          { _id: id, [`trials.${command}`]: { $gt: 0 } },
          { $inc: { [`trials.${command}`]: -1 } },
        );
      },
      count: async () => users.countDocuments({}),
      async list(page, size) {
        const docs = await users
          .find({})
          .sort({ lastUsed: -1, _id: 1 })
          .skip((page - 1) * size)
          .limit(size)
          .toArray();
        return docs.map(toUser);
      },
    },

    access: {
      get: async (id) => (await access.findOne({ _id: id }))?.status ?? null,
      async set(id, status) {
        await access.updateOne(
          { _id: id },
          { $set: { status, updatedAt: Date.now() } },
          { upsert: true },
        );
      },
      async remove(id) {
        await access.deleteOne({ _id: id });
      },
      async list() {
        const docs = await access.find({}).sort({ updatedAt: 1 }).toArray();
        return docs.map(({ _id, status }) => ({ id: _id, status }));
      },
    },

    premium: {
      get: async (id) => toPlan(await premium.findOne({ _id: id })),
      async set(id, { expiresAt, grantedAt }) {
        await premium.updateOne(
          { _id: id },
          { $set: { expiresAt, grantedAt } },
          { upsert: true },
        );
      },
      async remove(id) {
        await premium.deleteOne({ _id: id });
      },
      async list() {
        const docs = await premium.find({}).sort({ grantedAt: 1 }).toArray();
        return docs.map((doc) => ({ id: doc._id, ...toPlan(doc) }));
      },
    },

    monitors: {
      async add(monitor) {
        const _id = randomUUID().slice(0, 8);
        await monitors.insertOne({
          _id,
          ...monitor,
          status: null,
          lastCode: null,
          slowNow: false,
          lastCheckedAt: 0,
          lastChangedAt: null,
          createdAt: Date.now(),
        });
        return _id;
      },
      get: async (id) => toMonitor(await monitors.findOne({ _id: id })),
      async update(id, patch) {
        await monitors.updateOne({ _id: id }, { $set: patch });
      },
      async remove(id) {
        await monitors.deleteOne({ _id: id });
      },
      async listByOwner(ownerId) {
        const docs = await monitors
          .find({ ownerId })
          .sort({ createdAt: 1 })
          .toArray();
        return docs.map(toMonitor);
      },
      countByOwner: async (ownerId) => monitors.countDocuments({ ownerId }),
      count: async () => monitors.countDocuments({}),
      async due(now) {
        const docs = await monitors
          .find({ $expr: { $lte: [{ $add: ["$lastCheckedAt", "$intervalMs"] }, now] } })
          .toArray();
        return docs.map(toMonitor);
      },
    },

    async close() {
      await client.close();
    },
  };
}
