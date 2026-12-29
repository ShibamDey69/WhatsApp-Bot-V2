import { targetId } from "../../core/users/access.js";
import { CommandError } from "../../core/utils/errors.js";
import { displayName } from "../../core/users/names.js";
import {
  activePlans,
  daysText,
  grantPremium,
  planLabel,
  revokePremium,
} from "../../core/users/premium.js";

const DEFAULT_DAYS = 30;

const premiumCommand = ({ name, description, usage, apply }) => ({
  name,
  description: `Owner only: ${description}`,
  owner: true,
  quiet: true,
  thread: false,
  cooldown: 0,
  run: async ({ sock, db, parsed, args, chat, reply }) => {
    // A trailing number is the day count: "!premium @user 90"
    const rest = [...args];
    const days = /^\d{1,5}$/.test(rest.at(-1) ?? "")
      ? Number(rest.pop())
      : undefined;
    const id = await targetId(sock, { ...parsed, args: rest, chat }, usage);
    if (id.endsWith("@g.us")) {
      throw new CommandError(
        "Mention a user, or reply to their message.",
      );
    }

    const result = await apply(db, id, days);
    await reply(result(`*${await displayName(sock, db, id)}*`));
  },
});

export default [
  premiumCommand({
    name: "premium",
    description:
      "grant or extend premium (mention or reply) [days] (default 30, 0 = lifetime)",
    usage: "premium <@user> [days]",
    apply: async (db, id, days = DEFAULT_DAYS) => {
      const total = planLabel(await grantPremium(db, id, days));
      const added = days ? daysText(days) : "lifetime";
      return (name) => `Premium granted to ${name}: *${added}* (now ${total})`;
    },
  }),
  premiumCommand({
    name: "unpremium",
    description: "revoke a user's premium",
    usage: "unpremium <@user>",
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
