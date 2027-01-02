import fs from "fs-extra";
import { compress } from "./index.js";

process.on("message", async ({ input, output, name, target }) => {
  try {
    const buffer = await fs.readFile(input);
    const result = await compress(buffer, name, target);
    await fs.writeFile(output, result.data);
    process.send({
      ok: result.ok,
      ext: result.ext,
      note: result.note,
      causes: result.causes.map((error) => error.message),
    });
  } catch (error) {
    process.send({ error: error.message, user: error.name === "CommandError", cause: error.cause?.message });
  }
  process.exit(0);
});
