import { userId } from "../../core/access.js";
import { CommandError } from "../../core/errors.js";
import { isPremium } from "../../core/premium.js";
import config from "../../config.js";

const PAGE_SIZE = 10;
const DAY_MS = 86_400_000;
const FALLBACK_USER_NAME = "User";

const relative = (timestamp) => {
  if (!timestamp) return "never";
  const seconds = Math.max(1, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)}h ago`;
  return `${Math.round(seconds / 86400)}d ago`;
};

const premiumLabel = (premium, id) => {
  if (!isPremium(premium, id)) return "none";
  const { expires } = premium[id];
  return expires
    ? `${Math.ceil((expires - Date.now()) / DAY_MS)} days left`
    : "lifetime";
};

const trialsLabel = (user, commands) =>
  [...new Set(commands.values())]
    .filter((command) => command.premium && command.trial > 0)
    .map(
      (command) =>
        `${command.name} ${user?.trials?.[command.name] ?? 0}/${command.trial}`,
    )
    .join(", ") || "none";

async function resolveUser(sock, { args, mentions, quoted, chat }) {
  const number = args.find((value) => /^\d{6,}$/.test(value));
  const jid =
    mentions[0] ?? quoted ?? (number && `${number}@s.whatsapp.net`) ?? chat;
  
  return userId(sock, jid);
}

export default {
  name: "database",
  aliases: ["db"],
  description: `Owner only: inspect the database — ${config.prefix}db, ${config.prefix}db user <mention>, ${config.prefix}db users [page]`,
  owner: true,
  quiet: true,
  thread: false,
  cooldown: 0,
  run: async ({ sock, db, parsed, args, chat, commands, reply }) => {
    const [sub] = args;

    if (sub === "user") {
      const id = await resolveUser(sock, { ...parsed, args, chat });
      const user = await db.users.get(id);

      if (!user) {
        throw new CommandError(
          `No record for ${user.name ?? FALLBACK_USER_NAME}.`,
        );
      }

      const access = db.data.ban[id]
        ? "banned"
        : db.data.allow[id]
          ? "allowed"
          : "default";

      await reply(
        [
          "*User record*",
          `*Name:* ${user.name ?? FALLBACK_USER_NAME}`,
          `*ID:* ${id}`,
          `*Uses:* ${user.uses}`,
          `*Last used:* ${relative(user.lastUsed)}`,
          `*Premium:* ${premiumLabel(db.data.premium, id)}`,
          `*Trials used:* ${trialsLabel(user, commands)}`,
          `*Access:* ${access}`,
        ].join("\n"),
      );

      db.save();
      return;
    }

    if (sub === "users") {
      const total = await db.users.count();
      const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      const page = Math.min(Math.max(Number(args[1]) || 1, 1), pages);
      const { users } = await db.users.list(page, PAGE_SIZE);

      const lines = users.map(
        (user, index) =>
          `${(page - 1) * PAGE_SIZE + index + 1}. *${user.name ?? FALLBACK_USER_NAME}* — ${user.uses} uses, ${relative(user.lastUsed)}${
            isPremium(db.data.premium, user.id) ? ", ★premium" : ""
          }`,
      );

      await reply(
        `*Users — page ${page}/${pages} (${total} total)*\n${lines.join("\n") || "none"}`,
      );

      db.save();
      return;
    }

    const premiumCount = Object.keys(db.data.premium).filter((id) =>
      isPremium(db.data.premium, id),
    ).length;

    await reply(
      [
        "*Database*",
        `*Driver:* ${config.dbDriver}`,
        `*Users:* ${await db.users.count()}`,
        `*Premium:* ${premiumCount}`,
        `*Allowed:* ${Object.keys(db.data.allow).length}`,
        `*Banned:* ${Object.keys(db.data.ban).length}`,
        "",
        `${config.prefix}db user <mention/reply/number> — one user's record`,
        `${config.prefix}db users [page] — all users, ${PAGE_SIZE} per page`,
      ].join("\n"),
    );

    db.save();
  },
};
