import config from "../../config.js";
import { resolveUser } from "../../core/access.js";
import { CommandError } from "../../core/errors.js";
import {
  daysText,
  grantPremium,
  isPremium,
  premiumLabel,
  revokePremium,
} from "../../core/premium.js";

const DEFAULT_DAYS = 30;
const FALLBACK_USER_NAME = "user";

const parseArgs = (args, usage) => {
  let number;
  let days;

  for (const arg of args) {
    if (arg.startsWith("@")) continue;

    if (number === undefined && /^\+?\d{7,15}$/.test(arg)) {
      number = arg.replace("+", "");
    } else if (days === undefined && /^\d{1,5}$/.test(arg)) {
      days = Number(arg);
    } else {
      throw new CommandError(
        `Usage: ${config.prefix}${usage}\nWrite numbers with country code and no spaces.`,
      );
    }
  }

  return { number, days };
};

const displayName = async (db, id) =>
  `*${(await db.users.name(id)) ?? FALLBACK_USER_NAME}*`;

const premiumCommand = ({ name, description, usage, apply }) => ({
  name,
  description: `Owner only: ${description}`,
  owner: true,
  quiet: true,
  thread: false,
  cooldown: 0,
  run: async ({ sock, db, parsed, args, chat, reply }) => {
    const { number, days } = parseArgs(args, usage);
    const id = await resolveUser(sock, { ...parsed, number, chat });
    if (id.endsWith("@g.us")) {
      throw new CommandError(
        "Mention a user, reply to their message, or give their number.",
      );
    }

    const result = apply(db.data.premium, id, days);
    db.save();
    await reply(result(await displayName(db, id)));
  },
});

export default [
  premiumCommand({
    name: "premium",
    description:
      "grant or extend premium (mention, reply, or number) [days] (default 30, 0 = lifetime)",
    usage: "premium <@user | number> [days]",
    apply: (premium, id, days = DEFAULT_DAYS) => {
      grantPremium(premium, id, days);
      const added = days ? daysText(days) : "lifetime";
      const total = premiumLabel(premium, id);
      return (name) => `Premium granted to ${name}: *${added}* (now ${total})`;
    },
  }),
  premiumCommand({
    name: "unpremium",
    description: "revoke a user's premium",
    usage: "unpremium <@user | number>",
    apply: (premium, id) => {
      const had = revokePremium(premium, id);
      return (name) =>
        had
          ? `Premium removed from ${name}.`
          : `${name} did not have premium.`;
    },
  }),
  {
    name: "premiums",
    aliases: ["subs"],
    description: "Owner only: list premium users and expiry",
    owner: true,
    quiet: true,
    thread: false,
    cooldown: 0,
    run: async ({ db, reply }) => {
      const ids = Object.keys(db.data.premium).filter((id) =>
        isPremium(db.data.premium, id),
      );
      const lines = await Promise.all(
        ids.map(
          async (id) =>
            `${await displayName(db, id)} — ${premiumLabel(db.data.premium, id)}`,
        ),
      );

      db.save();
      await reply(`*Premium users*\n${lines.join("\n") || "none"}`);
    },
  },
];
