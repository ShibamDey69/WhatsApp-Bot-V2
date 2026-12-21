import { extractMessageContent } from "baileys";
import { CommandError } from "../../core/errors.js";
import { getViewOnce } from "../../core/view-once.js";

const PAYLOAD_BUILDERS = {
  imageMessage: (buffer, media) => ({ image: buffer, caption: media.caption }),
  videoMessage: (buffer, media) => ({ video: buffer, caption: media.caption }),
  audioMessage: (buffer, media) => ({
    audio: buffer,
    mimetype: media.mimetype,
    ptt: media.ptt,
  }),
};

export default {
  name: "viewonce",
  aliases: ["retrieve", "rv"],
  description: "Retrieve quoted view-once media",
  cooldown: 4,
  thread: false,
  run: async ({ sock, chat, message }) => {
    const context = extractMessageContent(message.message)?.extendedTextMessage
      ?.contextInfo;
    if (!context?.stanzaId) {
      throw new CommandError("Quote a view-once message.");
    }

    const saved = getViewOnce(context.stanzaId);
    if (!saved) {
      throw new CommandError(
        "Not available. The bot must be running when the view-once is sent.",
      );
    }

    const buildPayload = PAYLOAD_BUILDERS[saved.type];
    if (!buildPayload) throw new CommandError("Unsupported media type.");

    await sock.sendMessage(chat, buildPayload(saved.buffer, saved.media), {
      quoted: message,
    });
  },
};
