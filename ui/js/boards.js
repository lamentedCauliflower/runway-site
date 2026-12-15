// The User's Boards, as `GET /api/boards` lists them: most recently Saved to
// first. The list is kept until a Save changes what it would say; the names are
// kept for good, so a message can name a Board without asking again.

import { ApiError, api, isRecord } from './api.js';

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
/** Counts the Users the site has had, so a list one asked for is not taken in for the next. */
let generation = 0;

/**
 * @param {unknown} data
 * @returns {data is Board}
 */
function isBoard(data) {
  return isRecord(data) && typeof data.id === 'number' && typeof data.name === 'string';
}

/**
 * @param {string} what
 * @returns {ApiError}
 */
function notBoards(what) {
  return new ApiError({
    status: 200,
    code: 'internal',
    message: `the site answered with something that is not ${what}`,
  });
}

/**
 * Checks what `GET /api/boards` answered: every item must be a Board, or the
 * whole list is refused.
 *
 * @param {unknown} data
 * @returns {Board[]}
 * @throws {ApiError} When it is not.
 */
function asBoards(data) {
  const items = isRecord(data) ? data.items : undefined;
  if (Array.isArray(items) && items.every(isBoard)) {
    return items.map(({ id, name }) => ({ id, name }));
  }
  throw notBoards('Boards');
}

/** @returns {Promise<Board[]>} */
function load() {
  const mine = generation;
  const asked = api('GET', '/boards')
    .then(asBoards)
    .then(
      (boards) => {
        // A list asked for by a User who has since signed out is not handed to the next.
        if (mine !== generation) return [];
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

/** Another User may sign in: nothing of this User's Boards, or their names, is kept. */
export function resetBoards() {
  generation += 1;
  cache = null;
  names.clear();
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
 * @throws {ApiError} When it is not.
 */
export function asBoard(data) {
  if (isBoard(data)) return { id: data.id, name: data.name };
  throw notBoards('a Board');
}
