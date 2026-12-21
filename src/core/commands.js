import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const COMMANDS_DIR = fileURLToPath(new URL("../commands/", import.meta.url));

export async function loadCommands() {
  const commands = new Map();

  for (const folder of await readdir(COMMANDS_DIR, { withFileTypes: true })) {
    if (!folder.isDirectory()) continue;

    const folderPath = join(COMMANDS_DIR, folder.name);

    for (const file of await readdir(folderPath)) {
      if (!file.endsWith(".js")) continue;

      const url = pathToFileURL(join(folderPath, file)).href;
      const { default: exported } = await import(url);

      for (const command of [].concat(exported)) {
        if (!command?.name || commands.has(command.name)) {
          throw new Error(
            `Invalid or duplicate command "${command?.name}" in ${file}`,
          );
        }

        command.file = url;
        commands.set(command.name, command);

        for (const alias of command.aliases ?? []) {
          if (!commands.has(alias)) commands.set(alias, command);
        }
      }
    }
  }

  return commands;
}
