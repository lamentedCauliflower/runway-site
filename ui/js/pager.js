// Paging by `next_cursor`, with no DOM: it asks for a page, hands the items on
// and says in which state the list is. How the items are drawn is the caller's.

import { asApiError } from './api.js';

/**
 * @typedef {object} PagerState
 * @property {'idle' | 'loading' | 'failed' | 'ended'} status `idle` has a next page to ask for.
 * @property {import('./api.js').ApiError | null} error Why it `failed`.
 * @property {number} count How many items came so far.
 * @property {string | undefined} cursor Where the next page starts; `undefined` for the first.
 */

/**
 * A pager that asks for pages by `next_cursor` and reports each page and its own state.
 *
 * @template T
 * @param {object} options
 * @param {(cursor: string | undefined) => Promise<{ items: T[], next_cursor: string | null }>} options.load
 * @param {(items: T[], first: boolean) => void} options.onPage
 * @param {(state: PagerState) => void} options.onState
 * @param {{ count: number, cursor: string | undefined, ended: boolean }} [options.resume] Where an earlier pager stopped, so this one goes on from there: what came is the caller's to draw again.
 */
export function createPager({ load, onPage, onState, resume }) {
  /** @type {PagerState} */
  const fresh = { status: 'idle', error: null, count: 0, cursor: undefined };
  /** @type {PagerState} */
  let state = resume
    ? {
        status: resume.ended ? 'ended' : 'idle',
        error: null,
        count: resume.count,
        cursor: resume.cursor,
      }
    : fresh;
  let pages = resume ? 1 : 0;
  // Each restart is a new run: a page that comes back for an older one is dropped.
  let run = 0;

  /** @param {Partial<PagerState>} change */
  function set(change) {
    state = { ...state, ...change };
    onState(state);
  }

  /** Asks for the next page, when there is one and none is on its way. */
  async function more() {
    if (state.status !== 'idle') return;
    const mine = run;
    set({ status: 'loading', error: null });
    try {
      const page = await load(state.cursor);
      if (mine !== run) return;
      onPage(page.items, pages++ === 0);
      set({
        status: page.next_cursor === null ? 'ended' : 'idle',
        count: state.count + page.items.length,
        cursor: page.next_cursor ?? undefined,
      });
    } catch (error) {
      if (mine !== run) return;
      set({ status: 'failed', error: asApiError(error) });
    }
  }

  /** Asks again for the page that failed. */
  function retry() {
    if (state.status !== 'failed') return Promise.resolve();
    set({ status: 'idle', error: null });
    return more();
  }

  /** Starts the list again from its first page. */
  function restart() {
    run++;
    pages = 0;
    state = fresh;
    onState(state);
    return more();
  }

  /** Where the list stands, for a pager that goes on from it: a page still on its way is not counted, and is asked for again. */
  function resumeFrom() {
    return { count: state.count, cursor: state.cursor, ended: state.status === 'ended' };
  }

  return { more, retry, restart, resumeFrom, state: () => state };
}
