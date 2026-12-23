import { styleText } from "node:util";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import makeWASocket, {
  defaultReconnectPolicy,
  makeCacheableSignalKeyStore,
  useSqliteAuthState,
} from "baileys";
import config from "../config.js";
import logger from "./logger.js";
import { reconnected } from "./voice.js";

mkdirSync(config.authDir, { recursive: true });

const authPath = join(config.authDir, `${config.sessionId}.db`);

export async function createClient({ onMessage, onStop }) {
  const { state, saveCreds } = await useSqliteAuthState({ dbPath: authPath });

  const baileysLogger = logger.child({ module: "baileys" }, { level: "silent" });
  const groups = new Map();

  const getGroup = async (jid) => {
    if (!groups.has(jid)) groups.set(jid, await sock.groupMetadata(jid));
    return groups.get(jid);
  };

  if (!state.creds.account) {
    if (!config.phoneNumber) {
      throw new Error("Set PHONE_NUMBER in .env to pair this bot");
    }
    delete state.creds.me;
    delete state.creds.pairingCode;
  }

  const sock = makeWASocket({
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
    },
    logger: baileysLogger,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    autoConnect: false,
    reconnect: (context) => {
      const delay = defaultReconnectPolicy({
        ...context,
        isLoggedIn: Boolean(state.creds.account),
      });

      if (delay === false) {
        logger.fatal(
          { statusCode: context.statusCode },
          "Connection closed permanently",
        );
        setImmediate(onStop, 1);
      }

      return delay;
    },
    cachedGroupMetadata: getGroup,
  });

  const requestPairing = async () => {
    const code = await sock.requestPairingCode(config.phoneNumber, "LOVENEKO");
    console.log(
      styleText(
        ["bold", "black", "bgGreen"],
        ` Pairing code: ${code.slice(0, 4)}-${code.slice(4)} `,
      ),
    );
  };

  const invalidateGroup = (id) => groups.delete(id);

  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("groups.update", (updates) =>
    updates.forEach(({ id }) => invalidateGroup(id)),
  );
  sock.ev.on("group-participants.update", ({ id }) => invalidateGroup(id));

  sock.ev.on("connection.update", ({ connection, qr }) => {
    if (qr && !state.creds.me) {
      requestPairing().catch((error) =>
        logger.error({ err: error }, "pairing failed"),
      );
    }
    if (connection === "open") {
	 reconnected(sock).catch((err) => logger.error({ err }, "call rejoin failed"));
         logger.info("connected");
    }
  });

  sock.ev.on("messages.upsert", ({ messages, type }) => {
    const live = type === "notify";

    for (const message of messages) {
      onMessage(sock, message, { live, getGroup }).catch((error) =>
        logger.error({ err: error }, "message handling failed"),
      );
    }
  });

  return sock;
}
