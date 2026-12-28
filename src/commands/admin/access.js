import { userId } from "../../core/access.js";
import { displayName, idByName, nameArgs } from "../../core/names.js";

async function resolveTarget(sock, db, { args, mentions, quoted, chat }) {
  const name = !mentions.length && nameArgs(args).join(" ");
  return name
    ? idByName(sock, db, name)
    : userId(sock, mentions[0] ?? quoted ?? chat);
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
    const id = await resolveTarget(sock, db, { ...parsed, args, chat });
    await apply(db.access, id);
    await reply(`${label}: *${await displayName(sock, db, id)}*`);
  },
});

const listEntries = async (sock, db, entries, status) => {
  const names = await Promise.all(
    entries
      .filter((entry) => entry.status === status)
      .map(async ({ id }) => `*${await displayName(sock, db, id)}*`),
  );
  return names.join("\n") || "none";
};

export default [
  accessCommand({
    name: "permit",
    aliases: ["allow"],
    description:
      "let a user or group use the bot (mention, reply, name, or run in the chat)",
    label: "Permitted",
    apply: (access, id) => access.set(id, "allowed"),
  }),
  accessCommand({
    name: "revoke",
    aliases: ["unallow"],
    description: "remove a user's or group's permission",
    label: "Revoked",
    apply: async (access, id) => {
      if ((await access.get(id)) === "allowed") await access.remove(id);
    },
  }),
  accessCommand({
    name: "ban",
    description: "block a user or group, even if permitted",
    label: "Banned",
    apply: (access, id) => access.set(id, "banned"),
  }),
  accessCommand({
    name: "unban",
    description: "remove a ban (does not permit)",
    label: "Unbanned",
    apply: (access, id) => access.set(id, "allowed"),
  }),
  {
    name: "acl",
    description: "Owner only: list permitted and banned users and groups",
    owner: true,
    quiet: true,
    thread: false,
    cooldown: 0,
    run: async ({ sock, db, reply }) => {
      const entries = await db.access.list();
      const permitted = await listEntries(sock, db, entries, "allowed");
      const banned = await listEntries(sock, db, entries, "banned");
      await reply(`*Permitted*\n${permitted}\n\n*Banned*\n${banned}`);
    },
  },
];
