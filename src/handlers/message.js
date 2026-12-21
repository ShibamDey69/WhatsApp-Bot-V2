import config from "../config.js";
import { isOwnerId, userId } from "../core/access.js";
import { CommandError } from "../core/errors.js";
import logger from "../core/logger.js";
import { logMessage } from "../core/message-log.js";
import { parseMessage } from "../core/message.js";
import { cacheViewOnce } from "../core/view-once.js";
import { WorkerPool } from "../core/worker-pool.js";

const DEFAULT_COOLDOWN_SECONDS = 10;
const WAIT_MESSAGE = "Please wait a meowment...";
const GENERIC_FAILURE = "Something went wrong. Please try again later.";

const pool = new WorkerPool();

const describeCommands = (commands) => {
  const described = new Map();

  return [...commands].map(([name, command]) => {
    if (!described.has(command)) {
      described.set(
        command,
        Object.fromEntries(
          Object.entries(command).filter(
            ([, value]) => typeof value !== "function",
          ),
        ),
      );
    }
    return [name, described.get(command)];
  });
};

export function createMessageHandler({ commands, db }) {
  const { users, allow, ban, names } = db.data;

  const denialReason = ({ owner, command, chat, id }) => {
    if (owner) return null;
    if (ban[chat]) return "This chat is banned from using the bot.";
    if (ban[id]) return "You are banned from using the bot.";
    if (!allow[chat] && !allow[id]) {
      return "You are not permitted to use this bot. Ask the owner for access.";
    }
    if (command.owner)
      return "This command is only available to the bot owner.";
    return null;
  };

  const failureReply = (error, command) => {
    if (error?.cause || !(error instanceof CommandError)) {
      logger.error({ err: error, command: command.name }, "command failed");
    }
    return error instanceof CommandError ? error.message : GENERIC_FAILURE;
  };

  return async (sock, message, { live, getGroup }) => {
    const parsed = parseMessage(message);
    await logMessage(parsed, getGroup);

    const { chat, sender, fromMe, kind, text } = parsed;
    if (!live || kind === "system") return;

    if (allow[chat] && !ban[chat]) {
      cacheViewOnce(sock, message).catch((error) =>
        logger.debug({ err: error }, "view-once caching failed"),
      );
    }

    if (!text?.startsWith(config.prefix)) return;

    const [commandName, ...args] = text
      .slice(config.prefix.length)
      .trim()
      .split(/\s+/);
    const command = commands.get(commandName.toLowerCase());
    if (!command) return;

    const reply = (body) =>
      sock.sendMessage(chat, { text: body }, { quoted: message });

    const id = await userId(sock, fromMe ? sock.user.lid : sender);
    const owner = fromMe || (await isOwnerId(sock, id, config.owners));

    if (parsed.name && !fromMe && names[id] !== parsed.name) {
      names[id] = parsed.name;
      db.save();
    }

    const denial = denialReason({ owner, command, chat, id });
    if (denial) {
      await reply(denial);
      return;
    }

    const user = (users[id] ??= { uses: 0, lastUsed: 0 });
    const cooldownMs = (command.cooldown ?? DEFAULT_COOLDOWN_SECONDS) * 1000;
    const remainingMs = user.lastUsed + cooldownMs - Date.now();
    if (remainingMs > 0) {
      await reply(
        `Please wait ${Math.ceil(remainingMs / 1000)}s before using another command.`,
      );
      return;
    }

    user.lastUsed = Date.now();
    user.uses += 1;
    db.save();

    try {
      if (!command.quiet) await reply(WAIT_MESSAGE);

      if (command.thread === false) {
        await command.run({
          sock,
          db,
          parsed,
          message,
          args,
          chat,
          sender,
          owner,
          user,
          commands,
          reply,
        });
        return;
      }

      await pool.run({
        file: command.file,
        name: command.name,
        sock,
        db,
        parsed,
        message,
        args,
        chat,
        sender,
        owner,
        commands: describeCommands(commands),
        userId: id,
        sockUser: sock.user,
        data: db.data,
      });
    } catch (error) {
      await reply(failureReply(error, command)).catch((replyError) =>
        logger.warn({ err: replyError }, "failure reply could not be sent"),
      );
    }
  };
}
