// The list of Images every list of the site uses: it pages by `next_cursor`
// as the User nears the end, and shows the loading, the end, the empty and the
// failure states. The Images are kept by the pager and drawn by a view (the
// Grid; One at a time comes later), so the two stay apart.

import { createGrid } from './grid.js';
import { h } from './dom.js';
import { timer } from './loading.js';
import { createPager } from './pager.js';
import { curve, failTitle, saysOf } from './words.js';

/** How far below the screen the end of the list may be before the next page loads, in pixels. */
const NEAR = 1600;

/**
 * @typedef {object} ListOptions
 * @property {(cursor: string | undefined) => Promise<import('./catalogue.js').ImagesPage>} load
 * @property {{ title: string, text: string }} empty What an empty list says.
 * @property {string} end What the end of the list says.
 * @property {{ href: string, text: string }} badLink Where a wrong link goes instead.
 */

/**
 * @param {string} title
 * @param {string} text
 */
function bigWords(title, text) {
  return h('div', { class: 'empty' }, [curve(title, 'p'), h('p', { class: 'text' }, [text])]);
}

/**
 * A list of Images, paged and drawn as a Grid.
 *
 * @param {ListOptions} options
 * @returns {HTMLElement}
 */
export function imageList({ load, empty, end, badLink }) {
  const grid = createGrid();
  // Every Image that came, in order: a view draws from this list, not from the Grid's DOM.
  /** @type {import('./catalogue.js').ImageItem[]} */
  const loaded = [];
  const tail = h('div', { class: 'tail', 'aria-live': 'polite' });
  const root = h('section', { class: 'images' }, [grid.node, tail]);

  /** @param {import('./pager.js').PagerState} state */
  function showTail(state) {
    if (state.status === 'loading') return tail.replaceChildren(timer());
    if (state.status === 'ended') {
      return tail.replaceChildren(
        state.count ? h('p', { class: 'end' }, [end]) : bigWords(empty.title, empty.text),
      );
    }
    if (state.status === 'failed' && state.error) return tail.replaceChildren(failed(state));
    tail.replaceChildren();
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
        loaded.length = 0;
        grid.clear();
        pager.restart();
      });
    } else if (error.retryable) {
      action = h('button', { class: 'btn', type: 'button' }, ['Try again']);
      action.addEventListener('click', () => pager.retry());
    }
    return h('div', { class: first ? 'fail empty' : 'fail' }, [
      lead,
      text,
      action && h('p', { class: 'acts' }, [action]),
    ]);
  }

  const pager = createPager({
    load,
    onPage(items) {
      loaded.push(...items);
      grid.add(items);
    },
    onState(state) {
      showTail(state);
      // A short page, even an empty one, still has a cursor: keep going while the end is near.
      if (state.status === 'idle') requestAnimationFrame(() => near() && pager.more());
    },
  });

  const near = () => tail.isConnected && tail.getBoundingClientRect().top < innerHeight + NEAR;

  new IntersectionObserver((seen) => seen.some((entry) => entry.isIntersecting) && pager.more(), {
    rootMargin: `0px 0px ${NEAR}px 0px`,
  }).observe(tail);

  return root;
}
