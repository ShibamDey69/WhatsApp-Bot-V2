import config from "../../config.js";
import { CommandError } from "../../core/utils/errors.js";
import {
  buildSticker,
  downloadMedia,
  extractSound,
  findMedia,
  removeFile,
} from "../../core/media/sticker.js";

const SOUND_FLAGS = new Set(["--sound", "-s"]);

export default {
  name: "sticker",
  aliases: ["s", "stk"],
  description: `Make a sticker from an image, video or GIF (send or reply). Add --sound or -s to keep a video's sound`,
  cooldown: 5,
  media: true,
  thread: false,
  run: async ({ sock, parsed, args, chat, message }) => {
    const flags = args.map((arg) => arg.toLowerCase());
    if (flags.some((flag) => !SOUND_FLAGS.has(flag))) {
      throw new CommandError(
        `Usage: ${config.prefix}sticker [--sound | -s] — send or reply to an image or video.`,
      );
    }
    const withSound = flags.length > 0;

    const source = findMedia(message);
    if (!source) {
      throw new CommandError(
        "Send or reply to an image, video or GIF with the command.",
      );
    }
    if (withSound && source.kind !== "video") {
      throw new CommandError(
        `A sound sticker needs a video. This is ${source.kind === "image" ? "an image" : "a sticker"}, so it can't have sound.`,
      );
    }

    const media = await downloadMedia(source);
    let soundPath;

    try {
      const [stickerResult, soundResult] = await Promise.allSettled([
        buildSticker(media, { author: parsed.name }),
        withSound ? extractSound(media) : undefined,
      ]);
      soundPath = soundResult.value;

      for (const result of [stickerResult, soundResult]) {
        if (result.status === "rejected") throw result.reason;
      }

      const sticker = stickerResult.value;

      try {
        await sock.sendMessage(
          chat,
          soundPath ? { sticker, sound: { url: soundPath } } : { sticker },
          { quoted: message },
        );
      } catch (error) {
        // Baileys rejects a sound sticker for chats that can't carry one (channels, bots)
        if (soundPath && error?.output?.statusCode === 400) {
          throw new CommandError(error.message, { cause: error });
        }
        throw error;
      }
    } finally {
      if (soundPath) await removeFile(soundPath);
    }
  },
};
