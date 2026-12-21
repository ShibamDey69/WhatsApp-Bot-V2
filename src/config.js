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

const digits = (value) => value.replace(/\D/g, "");

export default Object.freeze({
  phoneNumber: digits(PHONE_NUMBER),
  owners: new Set([PHONE_NUMBER, ...OWNER.split(",")].map(digits).filter(Boolean)),
  sessionId: SESSION_ID,
  prefix: PREFIX,
  cooldownMs: Number(COOLDOWN_MS),
  logLevel: LOG_LEVEL,
  authDir: AUTH_DIR,
  dbFile: DB_FILE,
  maxTrackSec: Number(MAX_TRACK_MIN) * 60,
  maxCalls: Number(MAX_CALLS),
  maxQueue: Number(MAX_QUEUE),
  idleMs: Number(IDLE_MS),
});
