import config from "../../config.js";
import { CommandError } from "../../core/utils/errors.js";

const HISTORY_MESSAGES = 10;
const MAX_CHATS = 100;
const MAX_REPLY_CHARS = 4000;

const SYSTEM_PROMPT =
  "You are a helpful assistant living inside WhatsApp. Answer clearly and concisely in the language the user writes in. Plain text only; *bold* and _italic_ are allowed.";

const sessions = new Map();

const remember = (chat, messages) => {
  sessions.delete(chat);
  sessions.set(chat, messages.slice(-HISTORY_MESSAGES));
  if (sessions.size > MAX_CHATS) sessions.delete(sessions.keys().next().value);
};

const post = async (path, body, timeoutMs) => {
  let response;
  try {
    response = await fetch(`${config.aiBaseUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.aiApiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new CommandError(
      "The AI service could not be reached. Try again later.",
      { cause: error },
    );
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new CommandError(
      `The AI service rejected the request (HTTP ${response.status}).${
        detail ? ` ${detail.slice(0, 200)}` : ""
      }`,
    );
  }

  return response.json();
};

export default [
  {
    name: "ask",
    aliases: ["ai", "gpt"],
    description: "Ask the AI assistant anything (premium)",
    premium: true,
    trial: 5,
    cooldown: 4,
    requireEnv: ["aiApiKey"],
    thread: false,
    run: async ({ chat, args, reply }) => {
      const question = args.join(" ").trim();
      if (!question) {
        throw new CommandError(`Usage: ${config.prefix}ask <question>`);
      }

      const history = sessions.get(chat) ?? [];
      const data = await post(
        "/chat/completions",
        {
          model: config.aiModel,
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            ...history,
            { role: "user", content: question },
          ],
        },
        60_000,
      );

      const answer = data.choices?.[0]?.message?.content?.trim();
      if (!answer) {
        throw new CommandError("The AI returned an empty answer. Try again.");
      }

      remember(chat, [
        ...history,
        { role: "user", content: question },
        { role: "assistant", content: answer },
      ]);

      await reply(
        answer.length > MAX_REPLY_CHARS
          ? `${answer.slice(0, MAX_REPLY_CHARS)}…`
          : answer,
      );
    },
  },
  {
    name: "imagine",
    aliases: ["img", "image"],
    description: "Generate an image from a text prompt (premium)",
    premium: true,
    trial: 2,
    cooldown: 10,
    requireEnv: ["aiApiKey"],
    thread: false,
    run: async ({ sock, chat, message, args }) => {
      const prompt = args.join(" ").trim();
      if (!prompt) {
        throw new CommandError(`Usage: ${config.prefix}imagine <description>`);
      }

      const data = await post(
        "/images/generations",
        { model: config.aiImageModel, prompt },
        180_000,
      );

      const item = data.data?.[0];
      const image = item?.b64_json
        ? Buffer.from(item.b64_json, "base64")
        : item?.url
          ? Buffer.from(
              await (
                await fetch(item.url, { signal: AbortSignal.timeout(60_000) })
              ).arrayBuffer(),
            )
          : null;

      if (!image?.length) {
        throw new CommandError(
          "The AI returned no image. Try a different prompt.",
        );
      }

      await sock.sendMessage(chat, { image, caption: prompt }, { quoted: message });
    },
  },
  {
    name: "reset",
    aliases: ["forget"],
    description: "Clear this chat's AI conversation memory",
    cooldown: 5,
    quiet: true,
    thread: false,
    run: async ({ chat, reply }) => {
      sessions.delete(chat);
      await reply("Conversation memory cleared. I know nothing anymore.");
    },
  },
];
