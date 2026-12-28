import config from "../config.js";

const DAY_MS = 86_400_000;

export function isPremium(premium, id) {
  const plan = premium[id];
  if (!plan) return false;
  if (plan.expires && Date.now() >= plan.expires) {
    delete premium[id];
    return false;
  }
  return true;
}

export const daysText = (days) => `${days} day${days === 1 ? "" : "s"}`;

export function premiumLabel(premium, id) {
  if (!isPremium(premium, id)) return "none";
  const { expires } = premium[id];
  return expires
    ? `${daysText(Math.ceil((expires - Date.now()) / DAY_MS))} left`
    : "lifetime";
}

// Renewals stack on the time still left, and a lifetime plan is never shortened.
export function grantPremium(premium, id, days) {
  const active = isPremium(premium, id) ? premium[id] : null;
  const lifetime = days === 0 || active?.expires === 0;

  premium[id] = {
    expires: lifetime ? 0 : (active?.expires ?? Date.now()) + days * DAY_MS,
    granted: Date.now(),
  };
}

export const revokePremium = (premium, id) => {
  const active = isPremium(premium, id);
  delete premium[id];
  return active;
};

export const trialCommands = (commands) =>
  [...new Set(commands.values())].filter(
    (command) => command.premium && command.trial > 0,
  );

// The trial is reserved before the command runs, so parallel requests cannot
// overspend it. Call refund() if the command fails.
export async function premiumGate(db, { id, command }) {
  if (isPremium(db.data.premium, id)) return {};

  if (await db.users.bumpTrial(id, command.name, command.trial ?? 0)) {
    return { refund: () => db.users.refundTrial(id, command.name) };
  }

  return {
    denial: `This is a premium feature and your free trials are used up. Ask the owner to activate premium for you — ${config.prefix}plan shows your status.`,
  };
}
