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

export function grantPremium(premium, id, days) {
  premium[id] = {
    expires: days > 0 ? Date.now() + days * DAY_MS : 0,
    granted: Date.now(),
  };
}

export async function premiumGate(db, { id, command }) {
  if (isPremium(db.data.premium, id)) return null;

  const granted = await db.users.bumpTrial(id, command.name, command.trial ?? 0);
  if (granted) return null;

  return `This is a premium feature and your free trials are used up. Ask the owner to activate premium for you — ${config.prefix}plan shows your status.`;
}
