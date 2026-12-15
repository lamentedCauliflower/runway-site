// The Grid: a masonry of thumbnails. Each Image's space is reserved from its
// thumbnail's width and height, so nothing moves when the bytes arrive, and
// the photograph comes up as it arrives, as an exposure would.

import { altText, lookName, seasonName } from './catalogue.js';
import { h } from './dom.js';
import { bindMarks, likeButton, marksText, saveButton } from './marks.js';
import { openSave } from './save-panel.js';

/** The room between thumbnails, in pixels. */
const GAP = 8;
/** How wide a column likes to be, in pixels. */
const COLUMN = 236;
/** A ghost's height over its width. */
const GHOST_RATIO = 1.5;

/**
 * One Image of the Grid.
 *
 * @param {import('./catalogue.js').ImageItem} image
 */
function shot(image) {
  const { thumbnail } = image.renditions;
  const { designer, season } = image.collection;
  const picture = h('img', {
    src: thumbnail.url,
    width: String(thumbnail.width),
    height: String(thumbnail.height),
    alt: altText(image),
    loading: 'lazy',
    decoding: 'async',
  });
  const pic = h('a', { class: 'pic', href: `/images/${image.id}` }, [picture]);
  // The photograph comes up out of the dark once, as it arrives.
  picture.addEventListener('load', () => {
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) picture.classList.add('in');
  });
  picture.addEventListener('animationend', () => picture.classList.remove('in'));
  picture.addEventListener('error', () => pic.classList.add('broken'));

  return h('article', { class: 'shot', 'data-id': String(image.id) }, [
    pic,
    h('p', { class: 'marks' }, [marksText(image)]),
    h('div', { class: 'over' }, [
      h('p', { class: 'who' }, [h('a', { href: `/designers/${designer.id}` }, [designer.name])]),
      h('p', { class: 'when' }, [
        h('a', { href: `/collections/${image.collection.id}` }, [seasonName(season)]),
        ` · ${lookName(image)}`,
      ]),
      h('p', { class: 'acts' }, [likeButton(image), saveButton(image)]),
    ]),
  ]);
}

/** @param {import('./catalogue.js').ImageItem} image */
const ratioOf = ({ renditions: { thumbnail } }) => thumbnail.height / thumbnail.width;

/** A Grid that is not yet in the page: add Images to it, and put `node` on the page. */
export function createGrid() {
  const node = h('div', { class: 'items grid' });
  const life = new AbortController();
  bindMarks(node, life.signal, openSave);
  /** @type {{ id: number, node: HTMLElement, ratio: number }[]} */
  const placed = [];
  let width = 0;
  let columnWidth = 0;
  /** The height of each column so far. @type {number[]} */
  let heights = [];
  /** The ghosts of Images the catalogue has taken out: blurred blocks that take a column's room after the Images. @type {HTMLElement[]} */
  let blurs = [];

  /**
   * Lays out the items from `from` on, in the shortest column each.
   *
   * @param {number} from
   */
  function place(from) {
    const cap = Number.parseFloat(getComputedStyle(node).getPropertyValue('--cap')) || 0;
    for (const item of placed.slice(from)) {
      const height = columnWidth * item.ratio + cap;
      const column = heights.indexOf(Math.min(...heights));
      const { style } = item.node;
      style.setProperty('--w', `${columnWidth}px`);
      style.setProperty('--h', `${height}px`);
      style.setProperty('--x', `${column * (columnWidth + GAP)}px`);
      style.setProperty('--y', `${heights[column]}px`);
      heights[column] += height + GAP;
    }
    node.style.setProperty('--grid-h', `${Math.max(0, ...heights) - GAP}px`);
  }

  /** Lays everything out again for the room there is now. */
  function relayout() {
    if (!node.clientWidth) return;
    width = node.clientWidth;
    const columns = Math.max(2, Math.round((width + GAP) / (COLUMN + GAP)));
    columnWidth = (width - GAP * (columns - 1)) / columns;
    heights = Array(columns).fill(0);
    place(0);
    for (const ghost of blurs) {
      const height = columnWidth * GHOST_RATIO;
      const column = heights.indexOf(Math.min(...heights));
      const { style } = ghost;
      style.setProperty('--w', `${columnWidth}px`);
      style.setProperty('--h', `${height}px`);
      style.setProperty('--x', `${column * (columnWidth + GAP)}px`);
      style.setProperty('--y', `${heights[column]}px`);
      heights[column] += height + GAP;
    }
    node.style.setProperty('--grid-h', `${Math.max(0, ...heights) - GAP}px`);
  }

  const resize = new ResizeObserver(() => {
    if (node.clientWidth !== width) relayout();
  });
  resize.observe(node);

  return {
    node,
    /** @param {import('./catalogue.js').ImageItem[]} images */
    add(images) {
      const nodes = images.map(shot);
      const from = placed.length;
      placed.push(
        ...nodes.map((n, i) => ({ id: images[i].id, node: n, ratio: ratioOf(images[i]) })),
      );
      node.append(...nodes);
      if (width && !blurs.length) place(from);
      else relayout();
    },
    /**
     * Draws that many ghosts after the Images, in place of any it drew before.
     *
     * @param {number} count
     */
    ghosts(count) {
      for (const ghost of blurs) ghost.remove();
      blurs = Array.from({ length: count }, () => h('div', { class: 'ghost' }));
      node.append(...blurs);
      relayout();
    },
    /**
     * Takes an Image out and closes the gap it leaves.
     *
     * @param {number} id
     */
    remove(id) {
      const at = placed.findIndex((item) => item.id === id);
      if (at < 0) return;
      placed[at].node.remove();
      placed.splice(at, 1);
      relayout();
    },
    /**
     * Puts an Image back at a place in the list.
     *
     * @param {import('./catalogue.js').ImageItem} image
     * @param {number} index
     */
    put(image, index) {
      const at = Math.min(index, placed.length);
      const made = shot(image);
      placed.splice(at, 0, { id: image.id, node: made, ratio: ratioOf(image) });
      node.insertBefore(made, placed[at + 1]?.node ?? null);
      relayout();
    },
    /** Lays the Images out now that the Grid is on the page, so they can be scrolled to at once. */
    attached() {
      relayout();
    },
    /** Stops watching the page and lets go of the Images: the Grid is not used again. */
    dispose() {
      life.abort();
      resize.disconnect();
      placed.length = 0;
      blurs = [];
      node.replaceChildren();
    },
    /** Takes every Image out. */
    clear() {
      placed.length = 0;
      blurs = [];
      heights = heights.map(() => 0);
      node.replaceChildren();
      node.style.setProperty('--grid-h', '0px');
    },
  };
}
