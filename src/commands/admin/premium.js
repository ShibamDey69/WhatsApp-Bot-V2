import { userId } from "../../core/access.js";
import { CommandError } from "../../core/errors.js";
import { grantPremium, isPremium } from "../../core/premium.js";

const DAY_MS = 86_400_000;
const DEFAULT_DAYS = 30;
const FALLBACK_USER_NAME = "user";

const toDays = (args) => {
  const found = args.find((arg) => /^\d{1,3}$/.test(arg));
  return found === undefined ? DEFAULT_DAYS : Number(found);
};

const resolveUser = async (sock, { mentions, quoted, args, chat }) => {
  const number = args.find((arg) => /^\d{6,}$/.test(arg));
  const jid =
    mentions[0] ?? quoted ?? (number && `${number}@s.whatsapp.net`) ?? chat;
  return userId(sock, jid);
};

const displayName = async (db, id) =>
  `*${(await db.users.name(id)) ?? FALLBACK_USER_NAME}*`;

const daysLabel = (days) =>
  `*${days ? `${days} day${days === 1 ? "" : "s"}` : "lifetime"}*`;

export default [
  {
    name: "premium",
    description:
      "Owner only: grant premium to a user (mention, reply, or number) [days] (default 30, 0 = lifetime)",
    owner: true,
    quiet: true,
    thread: false,
    cooldown: 0,
    run: async ({ sock, db, parsed, args, chat, reply }) => {
      const id = await resolveUser(sock, { ...parsed, args, chat });
      if (id.endsWith("@g.us")) {
        throw new CommandError(
          "Mention a user, reply to their message, or give their number.",
        );
      }

      const days = toDays(args);
      grantPremium(db.data.premium, id, days);
      db.save();
      await reply(
        `Premium granted to ${await displayName(db, id)}: ${daysLabel(days)}`,
      );
    },
  },
  {
    name: "unpremium",
    description: "Owner only: revoke a user's premium",
    owner: true,
    quiet: true,
    thread: false,
    cooldown: 0,
    run: async ({ sock, db, parsed, args, chat, reply }) => {
      const id = await resolveUser(sock, { ...parsed, args, chat });
      const had = delete db.data.premium[id];
      db.save();
      await reply(
        had
          ? `Premium removed from ${await displayName(db, id)}.`
          : `${await displayName(db, id)} did not have premium.`,
      );
    },
  },
  {
    name: "premiums",
    aliases: ["subs"],
    description: "Owner only: list premium users and expiry",
    owner: true,
    quiet: true,
    thread: false,
    cooldown: 0,
    run: async ({ db, reply }) => {
      const lines = [];

      for (const id of [...Object.keys(db.data.premium)]) {
        if (!isPremium(db.data.premium, id)) continue;
        const { expires } = db.data.premium[id];
        const left = expires
          ? Math.ceil((expires - Date.now()) / DAY_MS)
          : null;
        lines.push(
          `${await displayName(db, id)} — ${
            left === null ? "lifetime" : `${left} day${left === 1 ? "" : "s"} left`
          }`,
        );
      }

      db.save();
      await reply(`*Premium users*\n${lines.join("\n") || "none"}`);
    },
  },
];
