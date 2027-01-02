import config from "../../config.js";
import { CommandError } from "../../core/utils/errors.js";
import {
  loop,
  pause,
  play,
  queue,
  resume,
  shuffle,
  skip,
  stop,
  volume
} from "../../core/voice/voice.js";

const voiceCommand = ({ cooldown = 2, action, ...definition }) => ({
  ...definition,
  cooldown,
  quiet: true,
  thread: false,
  run: async (context) => {
    const response = await action(context);
    if (response) await context.reply(response);
  },
});

export default [
  voiceCommand({
    name: "play",
    aliases: ["p"],
    description:
      "Play a song in a call (rings the group). Adds to the queue if one is running",
    cooldown: 3,
    action: ({ sock, args, chat, parsed }) => {
      if (!args.length) {
        throw new CommandError(
          `Usage: ${config.prefix}play <song name or YouTube link>`,
        );
      }
      return play(sock, chat, args.join(" "), parsed.name || "someone");
    },
  }),
  voiceCommand({
    name: "pause",
    description: "Pause the current song",
    action: ({ chat }) => pause(chat),
  }),
  voiceCommand({
    name: "resume",
    aliases: ["unpause"],
    description: "Resume the paused song",
    action: ({ chat }) => resume(chat),
  }),
  voiceCommand({
    name: "loop",
    aliases: ["repeat"],
    description: `Loop the current track or the whole queue. Use ${config.prefix}loop [off|track|queue], or no argument to cycle`,
    action: ({ args, chat }) => loop(chat, args[0]),
  }),
  voiceCommand({
    name: "skip",
    aliases: ["next"],
    description: `Skip songs. Use ${config.prefix}skip [number]`,
    action: ({ args, chat }) => skip(chat, args[0]),
  }),
  voiceCommand({
    name: "queue",
    aliases: ["q", "np"],
    description: "Show what's playing and the queue",
    action: ({ chat }) => queue(chat),
  }),
  voiceCommand({
    name: "shuffle",
    description: "Shuffle the upcoming queue",
    action: ({ chat }) => shuffle(chat),
  }),
  voiceCommand({
    name: "stop",
    aliases: ["leave"],
    description: "Stop the music and leave the call",
    action: ({ chat }) => stop(chat),
  }),
  voiceCommand({
    name: "volume",
    aliases: ["v", "vl"],
    description: "Show what's playing and the queue",
    action: ({ args, chat }) => volume(chat,args[0]),
  }),
];
