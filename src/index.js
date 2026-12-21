import config from "./config.js";
import { createClient } from "./core/client.js";
import { loadCommands } from "./core/commands.js";
import { openDatabase } from "./core/database.js";
import logger from "./core/logger.js";
import { shutdown as shutdownVoice } from "./core/voice.js";
import { createMessageHandler } from "./handlers/message.js";

async function main() {
  const db = await openDatabase(config.dbFile);
  const commands = await loadCommands();
  let sock;
  let stopping = false;

  const stop = async (exitCode = 0) => {
    if (stopping) return;
    stopping = true;

    const steps = [
      ["voice shutdown", shutdownVoice],
      ["socket close", () => sock.destroy()],
      ["database flush", () => db.flush()],
    ];

    for (const [label, step] of steps) {
      try {
        await step();
      } catch (error) {
        logger.error({ err: error }, `${label} failed`);
      }
    }

    process.exit(exitCode);
  };

  sock = await createClient({
    onMessage: createMessageHandler({ commands, db }),
    onStop: stop,
  });

  process.on("unhandledRejection", (error) =>
    logger.error({ err: error }, "unhandled rejection"),
  );
  process.once("SIGINT", () => stop());
  process.once("SIGTERM", () => stop());

  // Permanent failures are reported by the reconnect policy.
  sock
    .connect()
    .catch((error) => logger.debug({ err: error }, "connection ended"));
}

main().catch((error) => {
  logger.fatal({ err: error }, "startup failed");
  process.exit(1);
});
