export const MIN_INTERVAL_MS = 60_000;
export const MAX_INTERVAL_MS = 24 * 60 * 60_000;

export const INTERVAL_PRESETS = [
  "1m", "5m", "15m", "30m", "1h", "6h", "12h", "24h",
];

export const METHODS = ["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH"];

const UNITS = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };

// "5m", "90s", "2h", "1d" -> milliseconds, clamped to the allowed range.
export function parseInterval(text) {
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/i.exec(text ?? "");
  if (!match) return null;

  const ms = Number(match[1]) * UNITS[match[2].toLowerCase()];
  return Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, Math.round(ms)));
}

export function formatInterval(ms) {
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000}h`;
  if (ms % 60_000 === 0) return `${ms / 60_000}m`;
  return `${Math.round(ms / 1000)}s`;
}
