import {
  extractMessageContent,
  getContentType,
  isJidBot,
  isJidGroup,
  isJidMetaAI,
  isLidUser,
  isPnUser,
} from "baileys";
import { jidUser } from "./access.js";

const toMillis = (timestamp) => {
  const seconds =
    typeof timestamp === "object" ? timestamp?.toNumber?.() : Number(timestamp);
  return seconds ? seconds * 1000 : Date.now();
};

const isBotJid = (jid) => isJidBot(jid) || isJidMetaAI(jid);

export function parseMessage({
  key,
  message,
  messageStubType: stub,
  messageTimestamp,
  pushName: name,
}) {
  const {
    remoteJid: chat,
    remoteJidAlt,
    participant,
    participantAlt,
    fromMe,
  } = key;

  const content = extractMessageContent(message);
  const type = getContentType(content);
  const isGroup = isJidGroup(chat);
  const sender = isGroup ? participant : chat;
  const phoneJid = (
    isGroup ? [participant, participantAlt] : [chat, remoteJidAlt]
  ).find((jid) => isPnUser(jid));
  const isConversation =
    isGroup || isPnUser(chat) || isLidUser(chat) || isBotJid(chat);

  let kind = isGroup ? "group" : "private";
  if (isBotJid(sender)) kind = "bot";
  if (!isConversation || stub || !type || type === "protocolMessage") {
    kind = "system";
  }

  const context = content?.[type]?.contextInfo;
  const text = (
    content?.conversation ??
    content?.extendedTextMessage?.text ??
    content?.[type]?.caption
  )?.trim();

  return {
    chat,
    sender,
    fromMe,
    isGroup,
    kind,
    type,
    stub,
    name,
    timestamp: toMillis(messageTimestamp),
    text,
    mentions: context?.mentionedJid ?? [],
    quoted: context?.participant,
    number: phoneJid && jidUser(phoneJid),
  };
}
