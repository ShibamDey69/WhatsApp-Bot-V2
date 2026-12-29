import pino from "pino";
import config from "../../config.js";

const logger = pino({
  level: config.logLevel,
  transport: {
    target: "pino-pretty",
    options: {
      colorize: true,
      translateTime: "SYS:HH:MM:ss",
      customColors:
        "info:greenBright,warn:yellowBright,error:redBright,fatal:bgRed,debug:magentaBright,trace:gray",
      ignore: "pid,hostname",
      messageFormat: "{msg}",
    },
  },
});

export default logger;
