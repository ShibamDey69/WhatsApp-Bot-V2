const {
  PHONE_NUMBER = "",
  OWNER = "",
  SESSION_ID = "SHIBAM",
  PREFIX = "!",
  COOLDOWN_MS = "2000",
  LOG_LEVEL = "info",
  AUTH_DIR = "data/auth",
  DB_FILE = "data/db.json",
  MAX_TRACK_MIN = "10",
  MAX_CALLS = "5",
  MAX_QUEUE = "200",
  IDLE_MS = "120000",
} = process.env;

const digitsOnly = (value) => value.replace(/\D/g, "");

const toNumber = (name, value) => {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    throw new Error(`Invalid value for ${name}: "${value}"`);
  }
  return number;
};

export default Object.freeze({
  phoneNumber: digitsOnly(PHONE_NUMBER),
  owners: new Set(
    [PHONE_NUMBER, ...OWNER.split(",")].map(digitsOnly).filter(Boolean),
  ),
  sessionId: SESSION_ID,
  prefix: PREFIX,
  cooldownMs: toNumber("COOLDOWN_MS", COOLDOWN_MS),
  logLevel: LOG_LEVEL,
  authDir: AUTH_DIR,
  dbFile: DB_FILE,
  maxTrackSec: toNumber("MAX_TRACK_MIN", MAX_TRACK_MIN) * 60,
  maxCalls: toNumber("MAX_CALLS", MAX_CALLS),
  maxQueue: toNumber("MAX_QUEUE", MAX_QUEUE),
  idleMs: toNumber("IDLE_MS", IDLE_MS),
});
