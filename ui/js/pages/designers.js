// The Designer index: every Designer A to Z, endless, and a search that ranks
// them by how close their name is to the text, closest first. The text stays
// in the address, so Back brings the earlier search back.

import { get } from '../api.js';
import { asDesignersPage } from '../catalogue.js';
import { h } from '../dom.js';
import { listTail } from '../list-tail.js';
import { createPager } from '../pager.js';
import { thumb } from '../thumb.js';

/** How long the search waits after the last key before it asks, in milliseconds. */
const DEBOUNCE_MS = 250;

/**
 * The address of the index for a search text.
 *
 * @param {string} text
 */
const addressOf = (text) =>
  text ? `/designers?${new URLSearchParams({ q: text })}` : '/designers';

/**
 * The list of Designers for a search text, paged by `next_cursor`.
 *
 * @param {string} text Empty for the index, A to Z.
 * @returns {{ node: HTMLElement, dispose: () => void }}
 */
function designerList(text) {
  const rows = h('ol', { class: 'rows' });
  const root = h('section', { class: `names ${text ? 'ranked' : 'az'}` }, [rows]);
  let letter = '';

  const tail = listTail(
    {
      empty: { title: 'No Designers', text: 'The catalogue has no Designers to show yet.' },
      end: text ? 'That’s every Designer, the closest name first.' : 'That’s every Designer.',
      badLink: { href: '/designers', text: 'Open the Designers from A' },
      startAgain() {
        rows.replaceChildren();
        letter = '';
      },
    },
    () => pager,
  );

  const pager = createPager({
    load: async (cursor) =>
      asDesignersPage(await get('/designers', { q: text || undefined, cursor })),
    onPage(designers) {
      for (const designer of designers) {
        const initial = designer.name.charAt(0).toUpperCase();
        // The index is cut into letters; a ranked search has no alphabet to cut.
        if (!text && initial !== letter) {
          letter = initial;
          rows.append(h('li', { class: 'letter', 'aria-hidden': 'true' }, [letter]));
        }
        rows.append(
          h('li', {}, [
            h('a', { class: 'row', href: `/designers/${designer.id}` }, [
              thumb(designer.cover),
              h('span', { class: 'name' }, [designer.name]),
            ]),
          ]),
        );
      }
    },
    onState: tail.show,
  });

  root.append(tail.node);
  return { node: root, dispose: tail.dispose };
}

/**
 * The Designer index page, searching as the address says.
 *
 * @param {import('../router.js').Context} context
 * @returns {import('../router.js').Page}
 */
export function designersPage({ url }) {
  let shown = (url.searchParams.get('q') ?? '').trim();

  const input = h('input', {
    id: 'find-q',
    name: 'q',
    type: 'search',
    autocomplete: 'off',
    placeholder: 'Any part of a name',
    value: shown,
  });
  const form = h('form', { class: 'find', role: 'search' }, [
    h('label', { for: 'find-q' }, ['Find one by name; the closest comes first']),
    input,
  ]);
  let list = designerList(shown);
  const slot = h('div', { class: 'slot' }, [list.node]);
  const node = h('div', { class: 'page designers' }, [
    h('header', { class: 'head' }, [
      h('h1', { class: 'huge', tabindex: '-1' }, ['Designers']),
      form,
    ]),
    slot,
  ]);

  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  // The address this page owns: when it is another, the User has left and a navigation is under way.
  let address = location.pathname + location.search;

  /** Searches for what is typed now: the address takes the text, and the list starts again. */
  function search() {
    clearTimeout(timer);
    // A search the User left by Back or a link is not theirs to push any more, even while the
    // router has not yet drawn the next page (the node stays connected till then).
    if (!node.isConnected || location.pathname + location.search !== address) return;
    const text = input.value.trim();
    if (text === shown) return;
    shown = text;
    history.pushState(null, '', addressOf(text));
    address = location.pathname + location.search;
    list.dispose();
    list = designerList(text);
    slot.replaceChildren(list.node);
  }

  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(search, DEBOUNCE_MS);
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    search();
  });

  return { title: 'Designers', node, dispose: () => list.dispose() };
}
