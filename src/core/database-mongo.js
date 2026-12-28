const STATE = "state";
const USERS = "users";

const toUser = (doc) =>
  doc && {
    id: doc._id,
    uses: doc.uses ?? 0,
    lastUsed: doc.lastUsed ?? 0,
    trials: doc.trials ?? {},
    name: doc.name ?? null,
  };

export async function openMongoBackend({ mongoUrl, mongoDb }, mongodbModule) {
  if (!mongoUrl) {
    throw new Error("MONGO_URL is required when DB_DRIVER is mongodb.");
  }

  const mongodb = mongodbModule ?? (await import("mongodb"));

  const client = new mongodb.MongoClient(mongoUrl);
  await client.connect();
  const database = client.db(mongoDb);
  const state = database.collection(STATE);
  const users = database.collection(USERS);

  return {
    async loadState() {
      const data = {};
      let legacyUsers = null;
      let legacyNames = null;

      for await (const { _id, value } of state.find({})) {
        if (_id === "__proto__") continue;
        if (_id === "users") legacyUsers = value;
        else if (_id === "names") legacyNames = value;
        else data[_id] = value ?? {};
      }

      if (legacyUsers || legacyNames) {
        const records = legacyUsers ?? {};

        for (const [id, name] of Object.entries(legacyNames ?? {})) {
          (records[id] ??= { uses: 0, lastUsed: 0 }).name ??= name;
        }

        const operations = Object.entries(records).map(([id, record]) => ({
          updateOne: {
            filter: { _id: id },
            update: {
              $set: {
                uses: record.uses ?? 0,
                lastUsed: record.lastUsed ?? 0,
                trials: record.trials ?? {},
                ...(record.name ? { name: record.name } : {}),
              },
            },
            upsert: true,
          },
        }));

        if (operations.length) await users.bulkWrite(operations);
        await state.deleteMany({ _id: { $in: ["users", "names"] } });
      }

      return data;
    },

    async persistState(data) {
      const operations = Object.keys(data).map((key) => ({
        updateOne: {
          filter: { _id: key },
          update: { $set: { value: data[key] } },
          upsert: true,
        },
      }));

      if (operations.length) {
        await state.bulkWrite(operations, { ordered: true });
      }
    },

    createUsers() {
      return {
        async get(id) {
          return toUser(await users.findOne({ _id: id })) ?? null;
        },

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
            { $set: { name }, $setOnInsert: { uses: 0, lastUsed: 0, trials: {} } },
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
                $setOnInsert: { trials: {} },
              },
              { upsert: true, returnDocument: "after" },
            ),
          );
        },

        async bumpTrial(id, key, limit) {
          if (limit <= 0) return false;
          const { modifiedCount } = await users.updateOne(
            { _id: id, [`trials.${key}`]: { $not: { $gte: limit } } },
            { $inc: { [`trials.${key}`]: 1 } },
          );
          return modifiedCount === 1;
        },

        async refundTrial(id, key) {
          await users.updateOne(
            { _id: id, [`trials.${key}`]: { $gt: 0 } },
            { $inc: { [`trials.${key}`]: -1 } },
          );
        },

        async count() {
          return users.countDocuments({});
        },

        async list(page, size) {
          const docs = await users
            .find({})
            .sort({ lastUsed: -1, _id: 1 })
            .skip((page - 1) * size)
            .limit(size)
            .toArray();

          return {
            users: docs.map(toUser),
            total: await users.countDocuments({}),
          };
        },
      };
    },

    async close() {
      await client.close();
    },
  };
}
