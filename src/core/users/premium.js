import config from "../../config.js";

const DAY_MS = 86_400_000;

// Returns the plan if it is still running, removing it once it has expired.
export async function activePlan(db, id) {
  const plan = await db.premium.get(id);
  if (!plan) return null;
  if (plan.expiresAt && Date.now() >= plan.expiresAt) {
    await db.premium.remove(id);
    return null;
  }
  return plan;
}

export const daysText = (days) => `${days} day${days === 1 ? "" : "s"}`;

export function planLabel(plan) {
  if (!plan) return "none";
  return plan.expiresAt
    ? `${daysText(Math.ceil((plan.expiresAt - Date.now()) / DAY_MS))} left`
    : "lifetime";
}

export async function activePlans(db) {
  const now = Date.now();
  return (await db.premium.list()).filter(
    (plan) => !plan.expiresAt || plan.expiresAt > now,
  );
}

// Renewals stack on the time still left, and a lifetime plan is never shortened.
export async function grantPremium(db, id, days) {
  const active = await activePlan(db, id);
  const lifetime = days === 0 || active?.expiresAt === 0;
  const plan = {
    expiresAt: lifetime
      ? 0
      : (active?.expiresAt ?? Date.now()) + days * DAY_MS,
    grantedAt: Date.now(),
  };

  await db.premium.set(id, plan);
  return plan;
}

export async function revokePremium(db, id) {
  const active = Boolean(await activePlan(db, id));
  await db.premium.remove(id);
  return active;
}

export const trialCommands = (commands) =>
  [...new Set(commands.values())].filter(
    (command) => command.premium && command.trial > 0,
  );

// The trial is reserved before the command runs, so parallel requests cannot
// overspend it. Call refund() if the command fails.
export async function premiumGate(db, { id, command }) {
  if (await activePlan(db, id)) return {};

  if (await db.users.bumpTrial(id, command.name, command.trial ?? 0)) {
    return { refund: () => db.users.refundTrial(id, command.name) };
  }

  return {
    denial: `This is a premium feature and your free trials are used up. Ask the owner to activate premium for you — ${config.prefix}plan shows your status.`,
  };
}
