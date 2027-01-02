import config from "../config.js";
import { isOwnerId, userId } from "../core/users/access.js";
import { CommandError } from "../core/utils/errors.js";
import logger from "../core/utils/logger.js";
import { logMessage } from "../core/messaging/message-log.js";
import { sendButtons } from "../core/messaging/buttons.js";
import { parseMessage } from "../core/messaging/message.js";
import { premiumGate } from "../core/users/premium.js";
import { createSuggester } from "../core/bot/fuzzy.js";
import { WorkerPool } from "../core/bot/worker-pool.js";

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
  const suggest = createSuggester(commands);

  const denialReason = async ({ owner, command, chat, id }) => {
    if (owner) return null;
    const chatStatus = await db.access.get(chat);
    const userStatus = await db.access.get(id);
    if (chatStatus === "banned") return "This chat is banned from using the bot.";
    if (userStatus === "banned") return "You are banned from using the bot.";
    if (chatStatus !== "allowed" && userStatus !== "allowed") {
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
    await logMessage(parsed, getGroup, async () =>
      db.users.name(await userId(sock, parsed.chat)),
    );

    const { chat, sender, fromMe, kind, text } = parsed;
    if (!live || kind === "system") return;

    if (!text?.startsWith(config.prefix)) return;

    const [commandName, ...args] = text
      .slice(config.prefix.length)
      .trim()
      .split(/\s+/);
    const name = commandName.toLowerCase();
    const command = commands.get(name);

    const reply = (body) =>
      sock.sendMessage(chat, { text: body }, { quoted: message });

    if (!command) {
      if (!/^[\p{L}\p{N}]/u.test(name)) return;

      const matches = suggest(name);
      if (!matches.length) {
        await reply(`No commands available for "${name}". Send ${config.prefix}help to see them.`);
        return;
      }

      const list = matches.map((match) => config.prefix + match).join(", ");
      const text = `Unknown command. Did you mean ${list}?`;
      const buttons = matches
        .filter((match) => !commands.get(match).media)
        .map((match) => [
          config.prefix + match,
          `${config.prefix}${match} ${args.join(" ")}`.trim(),
        ]);

      if (buttons.length) await sendButtons(sock, chat, text, buttons, message);
      else await reply(text);
      return;
    }

    const id = await userId(sock, fromMe ? sock.user.lid : sender);
    const owner = fromMe || (await isOwnerId(sock, id, config.owners));

    let refund;

    try {
      if (parsed.name && !fromMe) {
        const currentName = await db.users.name(id);
        if (currentName !== parsed.name) await db.users.setName(id, parsed.name);
      }

      const denial = await denialReason({ owner, command, chat, id });
      if (denial) {
        await reply(denial);
        return;
      }

      // A follow-up to something already paid for, such as a move in a game.
      const continuing = command.continues?.({ chat, id, args }) ?? false;

      const previous = await db.users.get(id);
      const cooldownMs = (command.cooldown ?? DEFAULT_COOLDOWN_SECONDS) * 1000;
      const remainingMs = (previous?.lastUsed ?? 0) + cooldownMs - Date.now();
      if (!continuing && remainingMs > 0) {
        await reply(
          `Please wait ${Math.ceil(remainingMs / 1000)}s before using another command.`,
        );
        return;
      }

      const user = await db.users.recordUse(id);

      if (command.requireEnv?.some((key) => !config[key])) {
        await reply(
          `This command is not configured yet. The owner must set: ${command.requireEnv.join(", ")}.`,
        );
        return;
      }

      if (command.premium && !owner && !continuing) {
        const gate = await premiumGate(db, { id, command });
        if (gate.denial) {
          await reply(gate.denial);
          return;
        }
        refund = gate.refund;
      }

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
          id,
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
        id,
        user,
        sockUser: sock.user,
      });
    } catch (error) {
      await refund?.().catch((refundError) =>
        logger.warn({ err: refundError }, "trial could not be refunded"),
      );
      await reply(failureReply(error, command)).catch((replyError) =>
        logger.warn({ err: replyError }, "failure reply could not be sent"),
      );
    }
  };
}
