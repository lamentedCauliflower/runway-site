// The list of Images every list of the site uses: it pages by `next_cursor`
// as the User nears the end, and shows the loading, the end, the empty and the
// failure states. The Images are kept by the pager and drawn by a view (the
// Grid; One at a time comes later), so the two stay apart.

import { createGrid } from './grid.js';
import { h } from './dom.js';
import { listTail } from './list-tail.js';
import { createPager } from './pager.js';

/**
 * @typedef {object} ListOptions
 * @property {(cursor: string | undefined) => Promise<import('./catalogue.js').ImagesPage>} load
 * @property {{ title: string, text: string }} empty What an empty list says.
 * @property {string} end What the end of the list says.
 * @property {{ href: string, text: string }} badLink Where a wrong link goes instead.
 */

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
  const tail = listTail(
    {
      empty,
      end,
      badLink,
      startAgain() {
        loaded.length = 0;
        grid.clear();
      },
    },
    () => pager,
  );
  const root = h('section', { class: 'images' }, [grid.node, tail.node]);

  const pager = createPager({
    load,
    onPage(items) {
      loaded.push(...items);
      grid.add(items);
    },
    onState: tail.show,
  });

  return root;
}
