import { generateWAMessageFromContent } from "baileys";

const BIZ_NODE = {
  tag: "biz",
  attrs: {},
  content: [
    {
      tag: "interactive",
      attrs: { type: "native_flow", v: "1" },
      content: [{ tag: "native_flow", attrs: { v: "9", name: "mixed" } }],
    },
  ],
};

export async function sendButtons(sock, chat, text, buttons, quoted) {
  const content = {
    interactiveMessage: {
      body: { text },
      nativeFlowMessage: {
        messageVersion: 1,
        buttons: buttons.map(([label, id]) => ({
          name: "quick_reply",
          buttonParamsJson: JSON.stringify({ display_text: label, id }),
        })),
      },
    },
  };

  try {
    const { key, message } = generateWAMessageFromContent(chat, content, {
      userJid: sock.user.id,
      quoted,
    });
    await sock.relayMessage(chat, message, {
      messageId: key.id,
      additionalNodes: [BIZ_NODE],
    });
  } catch {
    await sock.sendMessage(chat, { text }, { quoted });
  }
}
