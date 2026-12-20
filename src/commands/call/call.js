import { play, queue, skip, stop } from "../../core/voice.js";

// Music in a call. Each chat has its own call and queue, up to MAX_CALLS at once.
const base = { quiet: true, cooldown: 2 };

export default [
  {
    ...base,
    name: "play",
    aliases: ["p"],
    description: "Play a song in a call (rings the group). Adds to the queue if one is running",
    cooldown: 3,
    thread:false,
    run: async ({ sock, args, chat, parsed, reply }) =>
      reply(
        args.length
          ? await play(sock, chat, args.join(" "), parsed.name || "someone")
          : "Usage: !play <song name or YouTube link>",
      ),
  },
  {
    ...base,
    name: "skip",
    aliases: ["next"],
    description: "Skip the current song",
    thread:false,
    run: ({ chat, reply }) => reply(skip(chat)),
  },
  {
    ...base,
    name: "queue",
    aliases: ["q", "np"],
    description: "Show what's playing and the queue",
    thread:false,
    run: ({ chat, reply }) => reply(queue(chat)),
  },
  {
    ...base,
    name: "stop",
    aliases: ["leave"],
    description: "Stop the music and leave the call",
    thread:false,
    run: async ({ chat, reply }) => {
      const msg = stop(chat);
      if (msg) await reply(msg);
    },
  },
];
