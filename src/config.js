const {
  PHONE_NUMBER = "",
  OWNER = "",
  SESSION_ID = "SHIBAM",
  PREFIX = "!",
  COOLDOWN_MS = "2000",
  LOG_LEVEL = "info",
  AUTH_DIR = "data/auth",
  DB_FILE = "data/db.json",
  DB_DRIVER = "sqlite",
  MONGO_URL = "",
  MONGO_DB = "wa-bot",
  MAX_TRACK_MIN = "10",
  MAX_CALLS = "5",
  MAX_QUEUE = "200",
  IDLE_MS = "120000",
  AI_API_KEY = "",
  AI_BASE_URL = "https://api.openai.com/v1",
  AI_MODEL = "gpt-4o-mini",
  AI_IMAGE_MODEL = "gpt-image-1",
  STICKER_PACK = "@ShibamDey69",
  STICKER_AUTHOR = "",
  MAX_MONITORS = "200",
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
    [PHONE_NUMBER, ...OWNER.split(",")].map((data) => toNumber(`OWNER`, digitsOnly(data))).filter(Boolean),
  ),
  sessionId: SESSION_ID,
  prefix: PREFIX,
  cooldownMs: toNumber("COOLDOWN_MS", COOLDOWN_MS),
  logLevel: LOG_LEVEL,
  authDir: AUTH_DIR,
  dbFile: DB_FILE,
  dbDriver: DB_DRIVER.trim().toLowerCase(),
  mongoUrl: MONGO_URL,
  mongoDb: MONGO_DB,
  maxTrackSec: toNumber("MAX_TRACK_MIN", MAX_TRACK_MIN) * 60,
  maxCalls: toNumber("MAX_CALLS", MAX_CALLS),
  maxQueue: toNumber("MAX_QUEUE", MAX_QUEUE),
  idleMs: toNumber("IDLE_MS", IDLE_MS),
  aiApiKey: AI_API_KEY,
  aiBaseUrl: AI_BASE_URL.replace(/\/+$/, ""),
  aiModel: AI_MODEL,
  aiImageModel: AI_IMAGE_MODEL,
  stickerPack: STICKER_PACK,
  stickerAuthor: STICKER_AUTHOR,
  maxMonitors: toNumber("MAX_MONITORS", MAX_MONITORS),
});
