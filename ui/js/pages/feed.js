// The Feed: the page the site opens on, an endless Grid of Images from every
// Designer and Collection, shuffled afresh each time it is opened. Its order
// and filters are read as a sentence in the dock and kept in the address.

import { api } from '../api.js';
import { asImagesPage } from '../catalogue.js';
import { h } from '../dom.js';
import { feedAddress, feedLine, filtersOf, nameThem } from '../feed-line.js';
import { imageList } from '../image-list.js';
import { navigate } from '../router.js';

/** The phrase that opened the panel whose choice made this page: it takes the focus. */
let focusPhrase = '';

/**
 * The Feed page: the Grid of every Image, filtered and ordered as the address says.
 *
 * @param {import('../router.js').Context} context
 * @returns {import('../router.js').Page}
 */
export function feedPage({ url, restored }) {
  // The order and the filters go with every page; one that is not set stays out.
  const filters = filtersOf(url.searchParams);

  const list = imageList({
    load: async (cursor) =>
      asImagesPage(await api('GET', '/images', { query: { ...filters, cursor } })),
    empty: {
      title: 'Nothing fits',
      text: 'No Image fits every filter in the line below. Change one of them, or open the Feed without filters from Feed in the dock.',
    },
    end: 'That’s every Image that fits.',
    badLink: { href: '/', text: 'Open the Feed without it' },
    restored,
  });

  const line = feedLine(filters, (next, which) => {
    const address = feedAddress(next);
    if (address === location.pathname + location.search) return;
    focusPhrase = which;
    navigate(address);
  });
  // The page does not wait for the names: until they come, the id stands.
  nameThem(filters, line.phrase).catch((error) => {
    console.error('the Feed could not name its filters', error);
  });

  return {
    title: 'Feed',
    node: h('div', { class: 'page feed' }, [
      h('h1', { class: 'sr', tabindex: '-1' }, ['The Feed']),
      list.node,
    ]),
    line: h('div', {}, [line.node, list.line]),
    focus: () => {
      const which = focusPhrase;
      focusPhrase = '';
      return which ? line.phrase(which) : null;
    },
    dispose: list.dispose,
    save: list.save,
    attached: list.attached,
    restoreFocus: list.restoreFocus,
  };
}
