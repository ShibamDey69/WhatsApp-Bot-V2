import yts from "yt-search";
import { CommandError } from "../../core/utils/errors.js";
import { formatDuration } from "../../core/utils/format.js";
import { isYoutubeUrl, sendYoutubeMedia } from "../../core/media/youtube.js";

const durationLine = (info) =>
  `*Duration:* ${formatDuration(info.durationSec)} min`;

const urlCommand = ({ type, label, caption, ...definition }) => ({
  ...definition,
  cooldown: 4,
  run: async ({ sock, args, chat, message }) => {
    const [url] = args;

    if (!url) throw new CommandError("Provide a YouTube URL.");
    if (!isYoutubeUrl(url)) throw new CommandError("Invalid YouTube URL.");

    await sendYoutubeMedia({ sock, chat, message, url, type, label, caption });
  },
});

export default [
  urlCommand({
    name: "youtubevideo",
    aliases: ["ytvideo", "ytv"],
    description: "Download YouTube video via URL",
    type: "video",
    label: "Video",
    caption: (info) =>
      `*Title:* ${info.title}\n${durationLine(info)}\n*Author:* ${info.author}`,
  }),
  urlCommand({
    name: "youtubeaudio",
    aliases: ["ytaudio", "yta"],
    description: "Download YouTube audio via URL",
    type: "audio",
    label: "Audio",
    caption: (info) =>
      `*Title:* ${info.title}\n${durationLine(info)}\n*Author:* ${info.author}\n*Link:* ${info.url}`,
  }),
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
