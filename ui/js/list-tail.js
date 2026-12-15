// What stands under every paged list: the loading line, the end, the empty
// state and the failure with its way out. A list gives its words and its
// pager; how its items are drawn is the list's own.

import { h } from './dom.js';
import { timer } from './loading.js';
import { curve, failTitle, saysOf } from './words.js';

/** How far below the screen the end of the list may be before the next page loads, in pixels. */
const NEAR = 1600;

/** @typedef {{ title: string, text: string }} Words */

/**
 * @typedef {object} TailOptions
 * @property {Words | ((shown: number) => Words | string)} empty What an empty list says, given how many Images the list holds; a string is a line of the end, for a list that holds none but is not without Saves.
 * @property {string | ((shown: number) => string)} end What the end of the list says, given how many Images the list holds.
 * @property {{ href: string, text: string }} badLink Where a wrong link goes instead.
 * @property {() => number} [count] How many Images the list holds now, which can be fewer than the pager loaded.
 * @property {() => void} startAgain Clears what was drawn and starts from the first page.
 */

/**
 * Draws big words over a line of text, for an empty list.
 *
 * @param {string} title
 * @param {string} text
 */
export function bigWords(title, text) {
  return h('div', { class: 'empty' }, [curve(title, 'p'), h('p', { class: 'text' }, [text])]);
}

/**
 * The tail of a list, and what to do with each state of its pager.
 *
 * @param {TailOptions} options
 * @param {() => { retry: () => unknown, restart: () => unknown, more: () => unknown }} pager
 *   Given late, because the pager is made with the tail's `show`.
 */
export function listTail({ empty, end, badLink, count, startAgain }, pager) {
  const node = h('div', { class: 'tail', 'aria-live': 'polite' });
  /** @type {import('./pager.js').PagerState | undefined} */
  let last;
  const size = count ?? (() => last?.count ?? 0);

  /** @param {string | ((shown: number) => string)} words */
  const endLine = (words) =>
    h('p', { class: 'end' }, [typeof words === 'function' ? words(size()) : words]);

  /** What an empty list shows. */
  function emptyWords() {
    const words = typeof empty === 'function' ? empty(size()) : empty;
    return typeof words === 'string' ? endLine(words) : bigWords(words.title, words.text);
  }

  /** @param {import('./pager.js').PagerState} state */
  function failed({ error, count, cursor }) {
    if (!error || error.code === 'unauthorized') return h('div', { class: 'fail' });
    const wrong = error.status === 400;
    const first = count === 0;
    const text = h('p', { class: first ? 'text' : 'err' }, [saysOf(error)]);
    const lead = first ? curve(wrong ? 'Wrong link' : failTitle(error.status), 'p') : null;
    /** @type {HTMLElement | null} */
    let action = null;
    if (wrong && cursor === undefined) {
      action = h('a', { class: 'btn', href: badLink.href }, [badLink.text]);
    } else if (wrong) {
      action = h('button', { class: 'btn', type: 'button' }, ['Start the list again']);
      action.addEventListener('click', () => {
        startAgain();
        pager().restart();
      });
    } else if (error.retryable) {
      action = h('button', { class: 'btn', type: 'button' }, ['Try again']);
      action.addEventListener('click', () => pager().retry());
    }
    return h('div', { class: first ? 'fail empty' : 'fail' }, [
      lead,
      text,
      action && h('p', { class: 'acts' }, [action]),
    ]);
  }

  /** @param {import('./pager.js').PagerState} state */
  function show(state) {
    last = state;
    if (state.status === 'loading') return node.replaceChildren(timer());
    if (state.status === 'ended') {
      return node.replaceChildren(size() ? endLine(end) : emptyWords());
    }
    if (state.status === 'failed' && state.error) return node.replaceChildren(failed(state));
    node.replaceChildren();
    // A short page, even an empty one, still has a cursor: keep going while the end is near.
    if (state.status === 'idle') requestAnimationFrame(() => near() && pager().more());
  }

  /** Draws the end again, for a list whose Images changed after it ended. */
  function refresh() {
    if (last?.status === 'ended') show(last);
  }

  const near = () => node.isConnected && node.getBoundingClientRect().top < innerHeight + NEAR;

  const watch = new IntersectionObserver(
    (seen) => seen.some((entry) => entry.isIntersecting) && pager().more(),
    { rootMargin: `0px 0px ${NEAR}px 0px` },
  );
  watch.observe(node);

  /** Stops watching for the end of the list: call it when the list leaves the page. */
  const dispose = () => watch.disconnect();

  return { node, show, refresh, dispose };
}
