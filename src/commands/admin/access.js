import { userId } from "../../core/access.js";

// Who a command applies to: @mention, replied-to user, a number, a group JID, else this chat.
async function target(sock, { args, mentions, quoted, chat }) {
  const arg = args.find((a) => /^\+?\d{7,15}$/.test(a) || a.endsWith("@g.us"));
  const jid =
    mentions[0] ??
    quoted ??
    (arg?.endsWith("@g.us") ? arg : arg && `${arg.replace(/\D/g, "")}@s.whatsapp.net`) ??
    chat;
  return userId(sock, jid);
}

// An id is only ever in one list: permit clears a ban, ban clears a permit.
const make = (name, aliases, description, done, change) => ({
  name,
  aliases,
  description: `Owner only: ${description}`,
  owner: true,
  quiet: true,
  thread: false,
  cooldown: 0,
  run: async ({ sock, parsed, args, chat, db, reply }) => {
    const id = await target(sock, { ...parsed, args, chat });
    change(db.data, id);
    db.save();
    await reply(`${done}: ${id.endsWith("@g.us") ? `group ${id}` : `@${(await userId(sock, id)).split("@")[0]}`}`);
  },
});

export default [
  make("permit", ["allow"], "let a user or group use the bot (mention, reply, number, or run in the chat)", "Permitted", (d, id) => {
    d.allow[id] = 1;
    delete d.ban[id];
  }),
  make("revoke", ["unallow"], "remove a user's or group's permission", "Revoked", (d, id) => {
    delete d.allow[id];
  }),
  make("ban", [], "block a user or group, even if permitted", "Banned", (d, id) => {
    d.ban[id] = 1;
    delete d.allow[id];
  }),
  make("unban", [], "remove a ban (does not permit)", "Unbanned", (d, id) => {
    d.allow[id] = 1;
    delete d.ban[id];
  }),
  {
    name: "acl",
    description: "Owner only: list permitted and banned ids",
    owner: true,
    quiet: true,
    thread: false,
    cooldown: 0,
    run: ({ db, reply }) => {
      const show = (map) => Object.keys(map).map((id) => id.replace(/@(lid|s\.whatsapp\.net)$/, "")).join("\n") || "none";
      return reply(`*Permitted*\n${show(db.data.allow)}\n\n*Banned*\n${show(db.data.ban)}`);
    },
  },
];
