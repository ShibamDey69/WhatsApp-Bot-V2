import config from "../../config.js";
import { CommandError } from "../../core/utils/errors.js";
import { sendButtons } from "../../core/messaging/buttons.js";
import {
  answerGame,
  confirmGuess,
  currentQuestion,
  endGame,
  hasGame,
  isGuessing,
  parseAnswer,
  rejectGuess,
  startGame,
  undoAnswer,
} from "../../core/games/akinator.js";

const command = `${config.prefix}aki`;
const LABELS = ["Yes", "No", "Don't know", "Probably", "Probably not"];
const PLAY_AGAIN = [["Play again", command]];
const GUESS_BUTTONS = [
  ["Yes, that's right", `${command} right`],
  ["No, keep going", `${command} wrong`],
  ["Stop", `${command} stop`],
];
const WORDS = ["back", "stop", "right", "wrong"];

const questionText = ({ number, question }) =>
  [
    `*Question ${number}:* ${question}`,
    "",
    ...LABELS.map((label, i) => `${i + 1}. ${label}`),
    "",
    `Tap a button or send ${command} <1-5 | back | stop>`,
  ].join("\n");

const questionButtons = ({ number }) =>
  [
    ...LABELS.map((label, i) => [label, `${i + 1}`]),
    ["Back", "back"],
    ["Stop", "stop"],
  ].map(([label, word]) => [label, `${command} ${word} ${number}`]);

export default {
  name: "akinator",
  aliases: ["aki"],
  description: `Think of a character and Akinator guesses it (premium). ${command} to start`,
  premium: true,
  trial: 3,
  quiet: true,
  thread: false,
  cooldown: 5,
  continues: ({ chat, id }) => hasGame(chat, id),
  run: async ({ sock, args, chat, id, message, reply }) => {
    const [word = "", number] = args.map((arg) => arg.toLowerCase());
    const answer = parseAnswer(word);
    const playing = hasGame(chat, id);
    const send = (text, buttons) =>
      sendButtons(sock, chat, text, buttons, message);

    const show = async (state) => {
      if (state.gaveUp) {
        return send("You win, I couldn't guess it.", PLAY_AGAIN);
      }
      if (!state.guess) {
        return send(questionText(state), questionButtons(state));
      }

      const { name, description, photo } = state.guess;
      const caption = `*I think it's ${name}*\n${description ?? ""}`;

      try {
        await sock.sendMessage(
          chat,
          { image: { url: photo }, caption },
          { quoted: message },
        );
      } catch {
        await reply(caption);
      }
      await send("Is that right?", GUESS_BUTTONS);
    };

    if (word && answer === undefined && !WORDS.includes(word)) {
      throw new CommandError(
        `Usage: ${command} [1-5 | back | stop | right | wrong]`,
      );
    }

    if (!word) {
      return show(
        playing ? currentQuestion(chat, id) : await startGame(chat, id),
      );
    }

    if (!playing) return send("No game running.", [["Start", command]]);

    if (word === "stop") {
      endGame(chat, id);
      return send("Akinator game ended.", PLAY_AGAIN);
    }

    if (isGuessing(chat, id)) {
      if (word === "right") {
        await confirmGuess(chat, id);
        return send("I win again!", PLAY_AGAIN);
      }
      if (word === "wrong") return show(await rejectGuess(chat, id));
      return show(currentQuestion(chat, id));
    }

    if (word === "right" || word === "wrong") {
      return show(currentQuestion(chat, id));
    }

    if (number && Number(number) !== currentQuestion(chat, id).number) {
      return show(currentQuestion(chat, id));
    }

    return show(
      word === "back"
        ? await undoAnswer(chat, id)
        : await answerGame(chat, id, answer),
    );
  },
};
