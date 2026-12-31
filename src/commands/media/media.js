import yts from "yt-search";
import config from "../../config.js";
import { CommandError } from "../../core/utils/errors.js";
import { formatDuration } from "../../core/utils/format.js";
import { isYoutubeUrl, sendYoutubeMedia } from "../../core/media/youtube.js";

const durationLine = (info) =>
  `*Duration:* ${formatDuration(info.durationSec)} min`;

const AUDIO_FLAGS = new Set(["-a", "--audio"]);

const caption = (info, audio) =>
  `*Title:* ${info.title}\n${durationLine(info)}\n*Author:* ${info.author}` +
  (audio ? `\n*Link:* ${info.url}` : "");

export default [
  {
    name: "ytdl",
    aliases: ["yt", "youtube"],
    description: "Download YouTube video via URL (-a / --audio for audio)",
    cooldown: 4,
    run: async ({ sock, args, chat, message }) => {
      const audio = args.some((arg) => AUDIO_FLAGS.has(arg));
      const url = args.find((arg) => !AUDIO_FLAGS.has(arg));

      if (!url) throw new CommandError(`Usage: ${config.prefix}ytdl <url> [-a | --audio]`);
      if (!isYoutubeUrl(url)) throw new CommandError("Invalid YouTube URL.");

      await sendYoutubeMedia({
        sock,
        chat,
        message,
        url,
        type: audio ? "audio" : "video",
        label: audio ? "Audio" : "Video",
        caption: (info) => caption(info, audio),
      });
    },
  },
  {
    name: "music",
    aliases: ["m", "song"],
    description: "Download YouTube audio via search query",
    cooldown: 4,
    run: async ({ sock, args, chat, message }) => {
      const query = args.join(" ");
      if (!query) throw new CommandError("Provide a music name.");

      const {
        videos: [video],
      } = await yts(query);
      if (!video) throw new CommandError("No results.");

      await sendYoutubeMedia({
        sock,
        chat,
        message,
        url: video.url,
        type: "audio",
        label: "Music",
        caption: (info) =>
          `*Title:* ${info.title}\n${durationLine(info)}\n*Views:* ${video.views}\n*Author:* ${info.author}`,
      });
    },
  },
];
