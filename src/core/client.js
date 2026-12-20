import { styleText } from "node:util";
import makeWASocket, {
  defaultReconnectPolicy,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
} from "baileys";
import config from "../config.js";
import logger from "./logger.js";

export async function createClient({ onMessage, onStop }) {
  
  const { state, saveCreds } = await useMultiFileAuthState(`${config.authDir}/${config.sessionId}`);
  const baileysLogger = logger.child(
    { module: "baileys" },
    { level: "silent" },
  );
  const groups = new Map();
  const getGroup = async (jid) => {
    if (!groups.has(jid)) groups.set(jid, await sock.groupMetadata(jid));
    return groups.get(jid);
  };

  if (!state.creds.account) {
    if (!config.phoneNumber)
      throw new Error("Set PHONE_NUMBER in .env to pair this bot");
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
          "Connection closed permanently!",
        );
        setImmediate(onStop, 1);
      }

      return delay;
    },
    cachedGroupMetadata: getGroup,
  });

  const pair = async () => {
    const code = await sock.requestPairingCode(config.phoneNumber);
    console.log(
      styleText(
        ["bold", "black", "bgGreen"],
        ` Pairing code: ${code.slice(0, 4)}-${code.slice(4)} `,
      ),
    );
  };

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("groups.update", (updates) =>
    updates.forEach(({ id }) => groups.delete(id)),
  );
  sock.ev.on("group-participants.update", ({ id }) => groups.delete(id));

  sock.ev.on("connection.update", ({ connection, qr }) => {
    if (qr && !state.creds.me)
      pair().catch((error) => logger.error({ err: error }, "pairing failed"));
    if (connection === "open") logger.info("connected");
  });

  sock.ev.on("messages.upsert", ({ messages, type }) => {
    // Only `notify` is live. `append` covers the bot's own sends.
    for (const message of messages) {
      onMessage(sock, message, { live: type === "notify", getGroup }).catch(
        (error) => logger.error({ err: error }, "message failed"),
      );
    }
  });

  return sock;
}
