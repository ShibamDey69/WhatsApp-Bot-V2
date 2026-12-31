import config from "../../config.js";
import { CommandError } from "../../core/utils/errors.js";
import { getFacebookVideo, isFacebookUrl } from "../../core/media/fbdl.js";
import { sendRemoteMedia } from "../../core/media/remote.js";

export default {
  name: "fbdl",
  aliases: ["fb", "facebook"],
  description: "Download a Facebook video via URL",
  cooldown: 4,
  run: async ({ sock, args, chat, message }) => {
    const [url] = args;

    if (!url) throw new CommandError(`Usage: ${config.prefix}fbdl <url>`);
    if (!isFacebookUrl(url)) throw new CommandError("Invalid Facebook URL.");

    const link = await getFacebookVideo(url);
    await sendRemoteMedia({ sock, chat, message, link, prefix: "fbdl" });
  },
};
