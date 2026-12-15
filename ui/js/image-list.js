// The list of Images every list of the site uses: it pages by `next_cursor`
// as the User nears the end, and shows the loading, the end, the empty and the
// failure states. The Images are kept by the list and drawn by a view (the
// Grid or One at a time), so the two stay apart: switching views draws the same
// loaded Images again, at the place the User was at, and loads nothing.

import { h } from './dom.js';
import { createGrid } from './grid.js';
import { lookName } from './catalogue.js';
import { hush, say } from './frame.js';
import { listTail } from './list-tail.js';
import { isLiked, onMark, seen, toggleLike } from './marks.js';
import { createOneAtATime } from './one-at-a-time.js';
import { createPager } from './pager.js';
import { currentView, onView, viewSwitch } from './views.js';

/**
 * What a list keeps for Back and Forward: the Images that came, where its paging stands and the Image the User opened.
 *
 * @typedef {object} ListSnapshot
 * @property {import('./catalogue.js').ImageItem[]} items
 * @property {{ count: number, cursor: string | undefined, ended: boolean }} resume
 * @property {string | undefined} opened The `data-id` of the Image whose item the User last clicked in.
 */

/**
 * @typedef {object} ListOptions
 * @property {(cursor: string | undefined) => Promise<import('./catalogue.js').ImagesPage>} load
 * @property {{ title: string, text: string }} empty What an empty list says.
 * @property {string} end What the end of the list says.
 * @property {{ href: string, text: string }} badLink Where a wrong link goes instead.
 * @property {(items: import('./catalogue.js').ImageItem[]) => void} [onFirst] Called with the first Images that come, and again when the list starts over.
 * @property {number} [current] The id of the Image the page is about, which the list marks where it shows it.
 * @property {boolean} [onlyLiked] Whether an Image that is un-Liked leaves the list, with an undo in the dock.
 * @property {unknown} [restored] What `save` gave when the User left this list, to draw it again as it was.
 */

/** @param {unknown} value @returns {value is ListSnapshot} */
function isSnapshot(value) {
  return (
    typeof value === 'object' &&
    value !== null &&
    'items' in value &&
    Array.isArray(value.items) &&
    'resume' in value &&
    typeof value.resume === 'object'
  );
}

/**
 * A list of Images, paged and drawn in the view the User chose: `node` goes on
 * the page, and `line` (the switch between the views) in the dock. `save`,
 * `attached` and `restoreFocus` are the page's hooks for Back and Forward: the
 * list is drawn again from what it kept, loads nothing it had, and goes on
 * from its cursor, so it is the same shuffle.
 *
 * @param {ListOptions} options
 * @returns {{ node: HTMLElement, line: HTMLElement, dispose: () => void, save: () => ListSnapshot, attached: () => void, restoreFocus: () => boolean }}
 */
export function imageList({
  load,
  empty,
  end,
  badLink,
  current,
  onFirst,
  restored,
  onlyLiked = false,
}) {
  /** Marks the current Image, once it is in the view. */
  function mark() {
    if (current === undefined) return;
    const found = view.node.querySelector(`[data-id="${current}"]`);
    found?.classList.add('current');
    found?.setAttribute('aria-current', 'true');
  }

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
  const tail = listTail(
    {
      empty,
      end,
      count: () => loaded.length,
      badLink,
      startAgain() {
        loaded.length = 0;
        view.clear();
      },
    },
    () => pager,
  );
  const root = h('section', { class: 'images' }, [view.node, tail.node]);
  const before = isSnapshot(restored) ? restored : undefined;
  /** The Image the User last opened from this list, which Back puts focus on. @type {string | undefined} */
  let opened = before?.opened;
  root.addEventListener(
    'click',
    (event) => {
      const item = event.target instanceof Element ? event.target.closest('[data-id]') : null;
      opened = item?.getAttribute('data-id') ?? undefined;
    },
    { signal: life.signal },
  );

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
    const previous = view;
    next.add(loaded);
    view = next;
    mark();
    previous.node.replaceWith(next.node);
    previous.dispose();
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
      tail.refresh();
    }, life.signal);
  }

  const pager = createPager({
    load: async (cursor) => {
      const sent = performance.now();
      const page = await load(cursor);
      seen(page.items, sent);
      return page;
    },
    onPage(items) {
      if (gone) return;
      // An Image that is un-Liked while its page was on the way never comes in.
      const fresh = onlyLiked ? items.filter(isLiked) : items;
      if (!loaded.length && fresh.length) onFirst?.(fresh);
      loaded.push(...fresh);
      view.add(fresh);
      mark();
    },
    onState(state) {
      if (gone) return;
      tail.show(state);
    },
    resume: before?.resume,
  });
  if (before) {
    // Drawn again from what came before, with nothing loaded: the pager goes on from its cursor.
    // An Image un-Liked elsewhere since the User left does not come back.
    loaded.push(...(onlyLiked ? before.items.filter(isLiked) : before.items));
    view.add(loaded);
    mark();
    tail.show(pager.state());
  }

  /** Lets go of what the list holds outside its own nodes: call it when the list leaves the page. */
  function dispose() {
    gone = true;
    life.abort();
    tail.dispose();
    view.dispose();
  }

  /** What Back and Forward need to draw the list again as it is. @returns {ListSnapshot} */
  function save() {
    return { items: [...loaded], resume: pager.resumeFrom(), opened };
  }

  /** Puts focus on the Image the User opened, when the list is drawn again. */
  function restoreFocus() {
    const id = opened;
    if (!id) return false;
    const link = view.node.querySelector(`[data-id="${CSS.escape(id)}"] a.pic`);
    if (!(link instanceof HTMLElement)) return false;
    link.focus({ preventScroll: true });
    return true;
  }

  return {
    node: root,
    line: viewSwitch(life.signal),
    dispose,
    save,
    // The Grid lays out from its width, which it has only once it is on the page.
    attached: () => view.attached(),
    restoreFocus,
  };
}
