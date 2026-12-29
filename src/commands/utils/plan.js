import config from "../../config.js";
import {
  activePlan,
  planLabel,
  trialCommands,
} from "../../core/users/premium.js";

const trialLines = (commands, user) => [
  "*Free trials*",
  ...trialCommands(commands).map((command) => {
    const left = Math.max(command.trial - (user.trials?.[command.name] ?? 0), 0);
    return `${config.prefix}${command.name}: ${left} of ${command.trial} left`;
  }),
  "",
  "Ask the owner for premium to unlock everything.",
];

export default {
  name: "plan",
  description: "Show your premium status and free trials",
  quiet: true,
  thread: false,
  cooldown: 5,
  run: async ({ id, user, owner, commands, db, reply }) => {
    const premium = await activePlan(db, id);

    const status = owner
      ? "Owner — everything unlocked"
      : premium
        ? `Premium — ${planLabel(premium)}`
        : "Free";

    const body =
      owner || premium
        ? "All premium features are unlimited for you."
        : trialLines(commands, user).join("\n");

    await reply(`*Your plan:* ${status}\n\n${body}`);
  },
};
