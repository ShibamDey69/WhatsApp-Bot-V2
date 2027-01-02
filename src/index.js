import { createClient } from "./core/bot/client.js";
import { loadCommands } from "./core/bot/commands.js";
import { openDatabase } from "./core/database/index.js";
import logger from "./core/utils/logger.js";
import { startMonitoring } from "./core/monitor/scheduler.js";
import { shutdown as shutdownVoice } from "./core/voice/voice.js";
import { createMessageHandler } from "./handlers/message.js";

async function main() {
  const db = await openDatabase();
  const commands = await loadCommands();
  let sock;
  let stopping = false;
  let stopMonitoring = () => {};

  const stop = async (exitCode = 0) => {
    if (stopping) return;
    stopping = true;

    const steps = [
      ["monitor shutdown", () => stopMonitoring()],
      ["voice shutdown", shutdownVoice],
      ["socket close", () => sock.destroy()],
      ["database close", () => db.close()],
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
  stopMonitoring = startMonitoring(sock, db);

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
