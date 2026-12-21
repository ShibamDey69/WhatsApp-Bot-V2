export default {
  name: "stats",
  description: "Show your command usage",
  cooldown: 60,
  run: ({ user, reply }) => reply(`Commands used: ${user.uses}`),
};
