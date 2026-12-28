import { userId } from "../../core/access.js";

const FALLBACK_USER_NAME = "user";
const FALLBACK_GROUP_NAME = "group";

async function resolveTarget(sock, { args, mentions, quoted, chat }) {
  const groupJid = args.find((value) => value.endsWith("@g.us"));
  return userId(sock, mentions[0] ?? quoted ?? groupJid ?? chat);
}

async function displayName(sock, db, id) {
  if (!id.endsWith("@g.us")) {
    return `*${(await db.users.name(id)) ?? FALLBACK_USER_NAME}*`;
  }

  try {
    const { subject } = await sock.groupMetadata(id);
    return `*${subject || FALLBACK_GROUP_NAME}*`;
  } catch {
    return `*${FALLBACK_GROUP_NAME}*`;
  }
}

const accessCommand = ({ name, aliases, description, label, apply }) => ({
  name,
  aliases,
  description: `Owner only: ${description}`,
  owner: true,
  quiet: true,
  thread: false,
  cooldown: 0,
  run: async ({ sock, parsed, args, chat, db, reply }) => {
    const id = await resolveTarget(sock, { ...parsed, args, chat });
    apply(db.data, id);
    db.save();
    await reply(`${label}: ${await displayName(sock, db, id)}`);
  },
});

const listEntries = async (sock, db, entries) => {
  const names = await Promise.all(
    Object.keys(entries).map((id) => displayName(sock, db, id)),
  );
  return names.join("\n") || "none";
};

export default [
  accessCommand({
    name: "permit",
    aliases: ["allow"],
    description:
      "let a user or group use the bot (mention, reply, group JID, or run in the chat)",
    label: "Permitted",
    apply: ({ allow, ban }, id) => {
      allow[id] = 1;
      delete ban[id];
    },
  }),
  accessCommand({
    name: "revoke",
    aliases: ["unallow"],
    description: "remove a user's or group's permission",
    label: "Revoked",
    apply: ({ allow }, id) => {
      delete allow[id];
    },
  }),
  accessCommand({
    name: "ban",
    description: "block a user or group, even if permitted",
    label: "Banned",
    apply: ({ allow, ban }, id) => {
      ban[id] = 1;
      delete allow[id];
    },
  }),
  accessCommand({
    name: "unban",
    description: "remove a ban (does not permit)",
    label: "Unbanned",
    apply: ({ allow, ban }, id) => {
      allow[id] = 1;
      delete ban[id];
    },
  }),
  {
    name: "acl",
    description: "Owner only: list permitted and banned ids",
    owner: true,
    quiet: true,
    thread: false,
    cooldown: 0,
    run: async ({ sock, db, reply }) => {
      const permitted = await listEntries(sock, db, db.data.allow);
      const banned = await listEntries(sock, db, db.data.ban);
      await reply(`*Permitted*\n${permitted}\n\n*Banned*\n${banned}`);
    },
  },
];
