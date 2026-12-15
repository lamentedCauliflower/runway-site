// The User's Boards, as `GET /api/boards` lists them: most recently Saved to
// first. The list is kept until a Save changes what it would say; the names are
// kept for good, so a message can name a Board without asking again.

import { api, isRecord } from './api.js';

const EVENT = 'runway:boards';

/**
 * @typedef {object} Board
 * @property {number} id
 * @property {string} name
 */

/** Every Board's name the site has met. @type {Map<number, string>} */
const names = new Map();
/** The list being fetched or fetched, until a Save makes it stale. @type {Promise<Board[]> | null} */
let cache = null;

/**
 * @param {unknown} data
 * @returns {Board[]}
 */
function asBoards(data) {
  const items = isRecord(data) ? data.items : undefined;
  if (!Array.isArray(items)) throw new Error('the site answered with something that is not Boards');
  return items.flatMap((item) =>
    isRecord(item) && typeof item.id === 'number' && typeof item.name === 'string'
      ? [{ id: item.id, name: item.name }]
      : [],
  );
}

/** @returns {Promise<Board[]>} */
function load() {
  const asked = api('GET', '/boards')
    .then(asBoards)
    .then(
      (boards) => {
        for (const board of boards) names.set(board.id, board.name);
        dispatchEvent(new Event(EVENT));
        return boards;
      },
      (error) => {
        if (cache === asked) cache = null;
        throw error;
      },
    );
  return asked;
}

/** The User's Boards, most recently Saved to first. A failure is not kept: the next call asks again. */
export function myBoards() {
  cache ??= load();
  return cache;
}

/**
 * What a Board is called, once the site has met it.
 *
 * @param {number} id
 * @returns {string | undefined}
 */
export function boardName(id) {
  return names.get(id);
}

/** A Save changes the order and the counts of the list, so it is asked for again next time. */
export function forgetBoards() {
  cache = null;
}

/**
 * Takes in a Board the User has just made.
 *
 * @param {Board} board
 */
export function boardMade(board) {
  names.set(board.id, board.name);
  cache = null;
  dispatchEvent(new Event(EVENT));
}

/**
 * Runs `run` whenever the site learns a Board's name, until `signal` aborts.
 *
 * @param {() => void} run
 * @param {AbortSignal} signal
 */
export function onBoardNames(run, signal) {
  addEventListener(EVENT, run, { signal });
}

/**
 * Checks what `POST /api/boards` answered.
 *
 * @param {unknown} data
 * @returns {Board}
 */
export function asBoard(data) {
  if (isRecord(data) && typeof data.id === 'number' && typeof data.name === 'string') {
    return { id: data.id, name: data.name };
  }
  throw new Error('the site answered with something that is not a Board');
}
