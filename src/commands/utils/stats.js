export default {
  name: "stats",
  description: "Show your command usage",
  cooldown: 60,
  run: async ({ db, id, reply }) => {
    const user = await db.users.get(id);
    await reply(`Commands used: ${user?.uses ?? 0}`);
  },
};
