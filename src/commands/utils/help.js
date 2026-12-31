import config from "../../config.js";
import { createSuggester } from "../../core/bot/fuzzy.js";

const ALIAS_TOPICS = new Set(["alias", "aliases"]);

export default {
  name: "help",
  aliases: ["h"],
  description: "List commands (help aliases for the alias menu)",
  cooldown: 10,
  run: ({ commands, args, reply }) => {
    const unique = [...new Set(commands.values())];
    const topic = args[0]?.toLowerCase();

    if (ALIAS_TOPICS.has(topic)) {
      const lines = unique
        .filter((command) => command.aliases?.length)
        .map(
          (command) =>
            `*${config.prefix}${command.name}*: ${command.aliases.map((alias) => config.prefix + alias).join(", ")}`,
        );
      return reply(`Command aliases:\n\n${lines.join("\n")}`);
    }

    if (topic) {
      const command = commands.get(topic);
      if (command) {
        const aliases = command.aliases?.length
          ? `\nAliases: ${command.aliases.map((alias) => config.prefix + alias).join(", ")}`
          : "";
        return reply(`*${config.prefix}${command.name}* - ${command.description}${aliases}`);
      }
      const matches = createSuggester(commands)(topic);
      return reply(
        matches.length
          ? `No command "${topic}". Did you mean ${matches.map((match) => config.prefix + match).join(", ")}?`
          : `No command "${topic}".`,
      );
    }

    const lines = unique.map(
      (command) => `*${config.prefix}${command.name}* - ${command.description}`,
    );
    return reply(
      `Here are the available commands:\n\n${lines.join("\n")}\n\n${config.prefix}help aliases - alias menu\n${config.prefix}help <command> - command details`,
    );
  },
};
