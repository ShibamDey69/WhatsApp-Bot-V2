export default {
  name: "stats",
  description: "Show your command usage",
  cooldown: 60,
  run: async ({ db, userId, reply }) => {
    const user = await db.users.get(userId);
    await reply(`Commands used: ${user?.uses ?? 0}`);
  },
};
