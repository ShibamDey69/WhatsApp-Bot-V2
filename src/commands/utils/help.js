import config from "../../config.js";

export default {
  name: "help",
  aliases: ["h"],
  description: "List commands",
  cooldown: 10,
  run: ({ commands, reply }) => {
    const lines = [...new Set(commands.values())].map((command) => {
      const aliases = command.aliases?.length
        ? ` (aliases: ${command.aliases.join(", ")})`
        : "";
      return `*${config.prefix}${command.name}*${aliases} - ${command.description}`;
    });

    return reply(`Here are the available commands:\n\n${lines.join("\n")}`);
  },
};
