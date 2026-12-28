import { userId } from "../../core/access.js";
import { CommandError } from "../../core/errors.js";
import {
  displayName,
  idByName,
  nameArgs,
  UNKNOWN_USER,
} from "../../core/names.js";
import {
  activePlan,
  activePlans,
  planLabel,
  trialCommands,
} from "../../core/premium.js";
import config from "../../config.js";

const PAGE_SIZE = 10;

const relative = (timestamp) => {
  if (!timestamp) return "never";
  const seconds = Math.max(1, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)}h ago`;
  return `${Math.round(seconds / 86400)}d ago`;
};

const trialsLabel = (user, commands) =>
  trialCommands(commands)
    .map(
      (command) =>
        `${command.name} ${user?.trials?.[command.name] ?? 0}/${command.trial}`,
    )
    .join(", ") || "none";

export default {
  name: "database",
  aliases: ["db"],
  description: `Owner only: inspect the database — ${config.prefix}db, ${config.prefix}db user <mention | name>, ${config.prefix}db users [page]`,
  owner: true,
  quiet: true,
  thread: false,
  cooldown: 0,
  run: async ({ sock, db, parsed, args, chat, commands, reply }) => {
    const [sub] = args;

    if (sub === "user") {
      const { mentions, quoted } = parsed;
      const name = !mentions.length && nameArgs(args.slice(1)).join(" ");
      const id = name
        ? await idByName(sock, db, name)
        : await userId(sock, mentions[0] ?? quoted ?? chat);
      const user = await db.users.get(id);

      if (!user) {
        throw new CommandError(
          `No record for *${await displayName(sock, db, id)}*.`,
        );
      }

      const access = (await db.access.get(id)) ?? "default";

      await reply(
        [
          "*User record*",
          `*Name:* ${user.name ?? UNKNOWN_USER}`,
          `*Uses:* ${user.uses}`,
          `*Last used:* ${relative(user.lastUsed)}`,
          `*Premium:* ${planLabel(await activePlan(db, id))}`,
          `*Trials used:* ${trialsLabel(user, commands)}`,
          `*Access:* ${access}`,
        ].join("\n"),
      );

      return;
    }

    if (sub === "users") {
      const total = await db.users.count();
      const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      const page = Math.min(Math.max(Number(args[1]) || 1, 1), pages);
      const users = await db.users.list(page, PAGE_SIZE);
      const premium = new Set((await activePlans(db)).map((plan) => plan.id));

      const lines = users.map(
        (user, index) =>
          `${(page - 1) * PAGE_SIZE + index + 1}. *${user.name ?? UNKNOWN_USER}* — ${user.uses} uses, ${relative(user.lastUsed)}${
            premium.has(user.id) ? ", ★premium" : ""
          }`,
      );

      await reply(
        `*Users — page ${page}/${pages} (${total} total)*\n${lines.join("\n") || "none"}`,
      );

      return;
    }

    const entries = await db.access.list();
    const countOf = (status) =>
      entries.filter((entry) => entry.status === status).length;

    await reply(
      [
        "*Database*",
        `*Driver:* ${config.dbDriver}`,
        `*Users:* ${await db.users.count()}`,
        `*Premium:* ${(await activePlans(db)).length}`,
        `*Allowed:* ${countOf("allowed")}`,
        `*Banned:* ${countOf("banned")}`,
        "",
        `${config.prefix}db user <mention/reply/name> — one user's record`,
        `${config.prefix}db users [page] — all users, ${PAGE_SIZE} per page`,
      ].join("\n"),
    );
  },
};
