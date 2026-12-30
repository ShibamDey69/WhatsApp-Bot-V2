import { AkinatorClient, Answers } from "akinator-client";
import { CommandError } from "../utils/errors.js";

const IDLE_MS = 5 * 60_000;
const UNREACHABLE = "Couldn't reach Akinator. Please try again in a while.";

const ANSWERS = new Map(
  [
    [Answers.Yes, ["1", "y", "yes"]],
    [Answers.No, ["2", "n", "no"]],
    [Answers.IDontKnow, ["3", "idk", "dk"]],
    [Answers.Probably, ["4", "p", "probably"]],
    [Answers.ProbablyNot, ["5", "pn"]],
  ].flatMap(([value, words]) => words.map((word) => [word, value])),
);

const games = new Map();
const keyOf = (chat, id) => `${chat}|${id}`;

export const parseAnswer = (word) => ANSWERS.get(word);
export const hasGame = (chat, id) => games.has(keyOf(chat, id));
export const isGuessing = (chat, id) => games.get(keyOf(chat, id))?.api.won === true;
export const endGame = (chat, id) => games.delete(keyOf(chat, id));

function keepAlive(key, game) {
  clearTimeout(game.timer);
  game.timer = setTimeout(() => {
    if (games.get(key) === game) games.delete(key);
  }, IDLE_MS).unref();
}

function snapshot({ api, number }) {
  if (api.won) {
    const { name, description, pictureUrl } = api.winResult;
    return { guess: { name, description, photo: pictureUrl } };
  }
  if (api.ko) return { gaveUp: true };
  return { number, question: api.question };
}

async function request(game, task) {
  if (game.busy) {
    throw new CommandError("Still thinking about your last answer.");
  }
  game.busy = true;
  try {
    await task();
  } catch (error) {
    throw new CommandError(UNREACHABLE, { cause: error });
  } finally {
    game.busy = false;
  }
}

export async function startGame(chat, id, Client = AkinatorClient) {
  const key = keyOf(chat, id);
  const game = {
    api: new Client({ language: "en", childMode: true, timeout: 20_000 }),
    number: 1,
    busy: false,
  };
  games.set(key, game);

  try {
    await request(game, () => game.api.start());
  } catch (error) {
    games.delete(key);
    throw error;
  }

  keepAlive(key, game);
  return snapshot(game);
}

export function currentQuestion(chat, id) {
  return snapshot(games.get(keyOf(chat, id)));
}

async function step(chat, id, task) {
  const key = keyOf(chat, id);
  const game = games.get(key);
  if (!game) {
    throw new CommandError("You have no Akinator game running.");
  }

  keepAlive(key, game);
  await request(game, () => task(game));

  const state = snapshot(game);
  if (state.gaveUp) games.delete(key);
  return state;
}

export const answerGame = (chat, id, answer) =>
  step(chat, id, async (game) => {
    await game.api.answer(answer);
    game.number += 1;
  });

// Akinator's guess was right: tell it, then end the game.
export async function confirmGuess(chat, id) {
  const game = games.get(keyOf(chat, id));
  if (!game?.api.won) throw new CommandError("There is no guess to confirm.");

  games.delete(keyOf(chat, id));
  // Only feeds Akinator's statistics; the game is over either way.
  await game.api.submitWin().catch(() => {});
}

// The guess was wrong: Akinator carries on with more questions or another guess.
export async function rejectGuess(chat, id) {
  const key = keyOf(chat, id);
  const game = games.get(key);
  if (!game?.api.won) throw new CommandError("There is no guess to reject.");

  keepAlive(key, game);
  try {
    await request(game, () => game.api.continue());
  } catch (error) {
    // Akinator can refuse to continue (its anti-bot check), so the game cannot go on.
    games.delete(key);
    throw new CommandError(
      "Akinator couldn't continue after the wrong guess, so you win this round.",
      { cause: error.cause ?? error },
    );
  }

  game.number += 1;
  const state = snapshot(game);
  if (state.gaveUp) games.delete(key);
  return state;
}

export const undoAnswer = (chat, id) =>
  step(chat, id, async (game) => {
    if (game.number === 1) return;
    await game.api.back();
    game.number -= 1;
  });
