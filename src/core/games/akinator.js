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
  if (state.guess || state.gaveUp) games.delete(key);
  return state;
}

export const answerGame = (chat, id, answer) =>
  step(chat, id, async (game) => {
    await game.api.answer(answer);
    game.number += 1;
  });

export const undoAnswer = (chat, id) =>
  step(chat, id, async (game) => {
    if (game.number === 1) return;
    await game.api.back();
    game.number -= 1;
  });
