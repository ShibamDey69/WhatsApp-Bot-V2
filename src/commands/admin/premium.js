import config from "../../config.js";
import { userId } from "../../core/access.js";
import { CommandError } from "../../core/errors.js";
import { displayName, idByName, nameArgs } from "../../core/names.js";
import {
  activePlans,
  daysText,
  grantPremium,
  planLabel,
  revokePremium,
} from "../../core/premium.js";

const DEFAULT_DAYS = 30;

// "!premium Asha Rao 90" -> name "Asha Rao", days 90
const parseArgs = (args, mentions, usage) => {
  const words = nameArgs(args);
  const days = /^\d{1,5}$/.test(words.at(-1) ?? "")
    ? Number(words.pop())
    : undefined;
  const name = words.join(" ") || undefined;

  if (name && mentions.length) {
    throw new CommandError(`Usage: ${config.prefix}${usage}`);
  }

  return { name, days };
};

const premiumCommand = ({ name, description, usage, apply }) => ({
  name,
  description: `Owner only: ${description}`,
  owner: true,
  quiet: true,
  thread: false,
  cooldown: 0,
  run: async ({ sock, db, parsed, args, chat, reply }) => {
    const { mentions, quoted } = parsed;
    const target = parseArgs(args, mentions, usage);
    const id = target.name
      ? await idByName(sock, db, target.name)
      : await userId(sock, mentions[0] ?? quoted ?? chat);

    if (id.endsWith("@g.us")) {
      throw new CommandError(
        "Mention a user, reply to their message, or give their name.",
      );
    }

    const result = await apply(db, id, target.days);
    await reply(result(`*${await displayName(sock, db, id)}*`));
  },
});

export default [
  premiumCommand({
    name: "premium",
    description:
      "grant or extend premium (mention, reply, or name) [days] (default 30, 0 = lifetime)",
    usage: "premium <@user | name> [days]",
    apply: async (db, id, days = DEFAULT_DAYS) => {
      const total = planLabel(await grantPremium(db, id, days));
      const added = days ? daysText(days) : "lifetime";
      return (name) => `Premium granted to ${name}: *${added}* (now ${total})`;
    },
  }),
  premiumCommand({
    name: "unpremium",
    description: "revoke a user's premium",
    usage: "unpremium <@user | name>",
    apply: async (db, id) => {
      const had = await revokePremium(db, id);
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
    run: async ({ sock, db, reply }) => {
      const lines = await Promise.all(
        (await activePlans(db)).map(
          async (plan) =>
            `*${await displayName(sock, db, plan.id)}* — ${planLabel(plan)}`,
        ),
      );

      await reply(`*Premium users*\n${lines.join("\n") || "none"}`);
    },
  },
];
