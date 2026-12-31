import config from "../../config.js";
import { CommandError } from "../../core/utils/errors.js";
import { getSocialMedia, isSocialUrl } from "../../core/media/igdl.js";
import { sendRemoteMedia } from "../../core/media/remote.js";

const MAX_ITEMS = 10;

export default {
  name: "igdl",
  aliases: ["ig", "instagram"],
  description: "Download Instagram media via URL",
  cooldown: 4,
  run: async ({ sock, args, chat, message }) => {
    const [url] = args;

    if (!url) throw new CommandError(`Usage: ${config.prefix}igdl <url>`);
    if (!isSocialUrl(url)) {
      throw new CommandError("Invalid Instagram URL.");
    }

    const links = await getSocialMedia(url);
    for (const link of links.slice(0, MAX_ITEMS)) {
      await sendRemoteMedia({ sock, chat, message, link, prefix: "social" });
    }
  },
};
