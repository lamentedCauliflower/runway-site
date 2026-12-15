// The list of Images every list of the site uses: it pages by `next_cursor`
// as the User nears the end, and shows the loading, the end, the empty and the
// failure states. The Images are kept by the list and drawn by a view (the
// Grid or One at a time), so the two stay apart: switching views draws the same
// loaded Images again, at the place the User was at, and loads nothing.

import { h } from './dom.js';
import { createGrid } from './grid.js';
import { hush, say } from './frame.js';
import { timer } from './loading.js';
import { isLiked, onMark, seen, toggleLike } from './marks.js';
import { createOneAtATime } from './one-at-a-time.js';
import { createPager } from './pager.js';
import { currentView, onView, viewSwitch } from './views.js';
import { lookName } from './catalogue.js';
import { curve, failTitle, saysOf } from './words.js';

/** How far below the screen the end of the list may be before the next page loads, in pixels. */
const NEAR = 1600;

/**
 * @typedef {object} ListOptions
 * @property {(cursor: string | undefined) => Promise<import('./catalogue.js').ImagesPage>} load
 * @property {{ title: string, text: string }} empty What an empty list says.
 * @property {string} end What the end of the list says.
 * @property {{ href: string, text: string }} badLink Where a wrong link goes instead.
 * @property {boolean} [onlyLiked] Whether an Image that is un-Liked leaves the list, with an undo in the dock.
 */

/**
 * @param {string} title
 * @param {string} text
 */
function bigWords(title, text) {
  return h('div', { class: 'empty' }, [curve(title, 'p'), h('p', { class: 'text' }, [text])]);
}

/**
 * A list of Images, paged and drawn in the view the User chose: `node` goes on
 * the page, and `line` (the switch between the views) in the dock.
 *
 * @param {ListOptions} options
 * @returns {{ node: HTMLElement, line: HTMLElement, dispose: () => void }}
 */
export function imageList({ load, empty, end, badLink, onlyLiked = false }) {
  /** @param {import('./views.js').View} choice */
  const make = (choice) => (choice === 'one' ? createOneAtATime() : createGrid());
  let shown = currentView();
  let view = make(shown);
  // Aborted by `dispose`: the list's listeners go with it, whatever view is in it.
  const life = new AbortController();
  let gone = false;
  // Every Image that came, in order: a view draws from this list, not from the Grid's DOM.
  /** @type {import('./catalogue.js').ImageItem[]} */
  const loaded = [];
  /** Images that left the list because they were un-Liked, by id, with the place each had. @type {Map<number, { image: import('./catalogue.js').ImageItem, index: number }>} */
  const left = new Map();
  /** @type {import('./pager.js').PagerState | undefined} */
  let lastState;
  const tail = h('div', { class: 'tail', 'aria-live': 'polite' });
  const root = h('section', { class: 'images' }, [view.node, tail]);

  /** The Image at the top of the screen (not the first in DOM order: the Grid's columns reorder), which a switch of views keeps there. */
  function anchor() {
    if (!root.isConnected) return undefined;
    /** @type {Element | undefined} */
    let found;
    let least = Number.POSITIVE_INFINITY;
    for (const child of view.node.children) {
      const { top, bottom } = child.getBoundingClientRect();
      if (bottom > 80 && top < innerHeight && top < least) {
        found = child;
        least = top;
      }
    }
    return found;
  }

  onView((choice) => {
    if (choice === shown) return;
    const place = anchor()?.getAttribute('data-id');
    shown = choice;
    const next = make(choice);
    next.add(loaded);
    view.node.replaceWith(next.node);
    view.dispose();
    view = next;
    view.attached();
    if (place) view.node.querySelector(`[data-id="${place}"]`)?.scrollIntoView({ block: 'start' });
  }, life.signal);

  if (onlyLiked) {
    onMark(({ id, liked }) => {
      if (gone) return;
      const at = loaded.findIndex((image) => image.id === id);
      if (!liked && at >= 0) {
        const [image] = loaded.splice(at, 1);
        left.set(id, { image, index: at });
        view.remove(id);
        say(`${lookName(image)} by ${image.collection.designer.name} left your Likes.`, {
          label: 'Like it again',
          run: () => {
            hush();
            void toggleLike(id);
          },
        });
      } else if (liked && left.has(id)) {
        const back = left.get(id);
        left.delete(id);
        if (!back) return;
        const index = Math.min(back.index, loaded.length);
        loaded.splice(index, 0, back.image);
        view.put(back.image, index);
      } else return;
      if (lastState) showTail(lastState);
    }, life.signal);
  }

  /** @param {import('./pager.js').PagerState} state */
  function showTail(state) {
    lastState = state;
    if (state.status === 'loading') return tail.replaceChildren(timer());
    if (state.status === 'ended') {
      return tail.replaceChildren(
        loaded.length ? h('p', { class: 'end' }, [end]) : bigWords(empty.title, empty.text),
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
        view.clear();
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
      if (gone) return;
      seen(items);
      // An Image that is un-Liked while its page was on the way never comes in.
      const shown = onlyLiked ? items.filter(isLiked) : items;
      loaded.push(...shown);
      view.add(shown);
    },
    onState(state) {
      if (gone) return;
      showTail(state);
      // A short page, even an empty one, still has a cursor: keep going while the end is near.
      if (state.status === 'idle') requestAnimationFrame(() => near() && pager.more());
    },
  });

  const near = () => tail.isConnected && tail.getBoundingClientRect().top < innerHeight + NEAR;

  const watch = new IntersectionObserver(
    (seen) => seen.some((entry) => entry.isIntersecting) && pager.more(),
    { rootMargin: `0px 0px ${NEAR}px 0px` },
  );
  watch.observe(tail);

  /** Lets go of what the list holds outside its own nodes: call it when the list leaves the page. */
  function dispose() {
    gone = true;
    life.abort();
    watch.disconnect();
    view.dispose();
  }

  return { node: root, line: viewSwitch(life.signal), dispose };
}
