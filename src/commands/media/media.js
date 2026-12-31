import yts from "yt-search";
import config from "../../config.js";
import { CommandError } from "../../core/utils/errors.js";
import { formatDuration } from "../../core/utils/format.js";
import { isYoutubeUrl, sendYoutubeMedia } from "../../core/media/youtube.js";
import {
  getFacebookMedia,
  getInstagramMedia,
  isFacebookUrl,
  isInstagramUrl,
  sendRemoteMedia,
} from "../../core/media/social.js";

const MAX_ITEMS = 10;
const isAudioFlag = (arg) => arg === "-a" || arg === "--audio";

const durationLine = (info) =>
  `*Duration:* ${formatDuration(info.durationSec)} min`;

const caption = (info, audio) =>
  `*Title:* ${info.title}\n${durationLine(info)}\n*Author:* ${info.author}` +
  (audio ? `\n*Link:* ${info.url}` : "");

const downloader = ({ site, isValid, send, ...definition }) => ({
  ...definition,
  cooldown: 4,
  run: async (context) => {
    const audio = context.args.some(isAudioFlag);
    const url = context.args.find((arg) => !isAudioFlag(arg));

    if (!url) {
      throw new CommandError(`Usage: ${config.prefix}${definition.name} <url> [-a | --audio]`);
    }
    if (!isValid(url)) throw new CommandError(`Invalid ${site} URL.`);

    await send({ ...context, url, audio });
  },
});

const sendSocial = (getMedia) => async ({ sock, chat, message, url, audio }) => {
  let sent = 0;
  for (const link of (await getMedia(url)).slice(0, MAX_ITEMS)) {
    sent += await sendRemoteMedia({ sock, chat, message, link, audio });
  }
  if (!sent) throw new CommandError("Photos have no audio.");
};

export default [
  downloader({
    name: "ytdl",
    aliases: ["yt", "youtube"],
    description: "Download YouTube video via URL (-a / --audio for audio)",
    site: "YouTube",
    isValid: isYoutubeUrl,
    send: ({ sock, chat, message, url, audio }) =>
      sendYoutubeMedia({
        sock,
        chat,
        message,
        url,
        type: audio ? "audio" : "video",
        label: audio ? "Audio" : "Video",
        caption: (info) => caption(info, audio),
      }),
  }),
  downloader({
    name: "igdl",
    aliases: ["ig", "instagram"],
    description: "Download Instagram media via URL (-a / --audio for audio)",
    site: "Instagram",
    isValid: isInstagramUrl,
    send: sendSocial(getInstagramMedia),
  }),
  downloader({
    name: "fbdl",
    aliases: ["fb", "facebook"],
    description: "Download a Facebook video via URL (-a / --audio for audio)",
    site: "Facebook",
    isValid: isFacebookUrl,
    send: sendSocial(getFacebookMedia),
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
