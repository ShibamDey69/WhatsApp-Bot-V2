import config from "../../config.js";
import { isPremium } from "../../core/premium.js";

const DAY_MS = 86_400_000;

export default {
  name: "plan",
  description: "Show your premium status and free trials",
  quiet: true,
  thread: false,
  cooldown: 5,
  run: async ({ id, user, owner, commands, db, reply }) => {
    const plan = db.data.premium[id];
    const premium = isPremium(db.data.premium, id);
    if (plan && !premium) db.save();

    const status = owner
      ? "Owner — everything unlocked"
      : premium
        ? plan.expires
          ? `Premium — ${Math.ceil((plan.expires - Date.now()) / DAY_MS)} days left`
          : "Premium — lifetime"
        : "Free";

    const body =
      owner || premium
        ? "All premium features are unlimited for you."
        : [
            "*Free trials*",
            ...[...new Set(commands.values())]
              .filter((command) => command.premium && command.trial > 0)
              .map(
                (command) =>
                  `${config.prefix}${command.name}: ${Math.max(
                    command.trial - (user.trials?.[command.name] ?? 0),
                    0,
                  )} of ${command.trial} left`,
              ),
            "",
            "Ask the owner for premium to unlock everything.",
          ].join("\n");

    await reply(`*Your plan:* ${status}\n\n${body}`);
  },
};
