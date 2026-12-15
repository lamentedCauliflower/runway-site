// The Feed: the page the site opens on, an endless Grid of Images from every
// Designer and Collection, shuffled afresh each time it is opened.

import { api } from '../api.js';
import { asImagesPage } from '../catalogue.js';
import { h } from '../dom.js';
import { imageList } from '../image-list.js';

/** What the address may carry to the Feed: the order and the filters. */
const PARAMETERS = [
  'order',
  'designer',
  'category',
  'gender',
  'city',
  'kind',
  'season_year',
  'season_term',
];

/**
 * The Feed page: the Grid of every Image, filtered and ordered as the address says.
 *
 * @param {import('../router.js').Context} context
 * @returns {import('../router.js').Page}
 */
export function feedPage({ url, restored }) {
  // The order and the filters go with every page; one that is not set stays out.
  const query = Object.fromEntries(
    PARAMETERS.map((name) => [name, url.searchParams.get(name)]).filter(([, value]) => value),
  );

  const list = imageList({
    load: async (cursor) =>
      asImagesPage(await api('GET', '/images', { query: { ...query, cursor } })),
    empty: {
      title: 'Nothing fits',
      text: 'No Image fits every filter. Change one of them, or open the Feed without filters from Feed in the dock.',
    },
    end: 'That’s every Image that fits.',
    badLink: { href: '/', text: 'Open the Feed without it' },
    restored,
  });

  return {
    title: 'Feed',
    node: h('div', { class: 'page feed' }, [
      h('h1', { class: 'sr', tabindex: '-1' }, ['The Feed']),
      list.node,
    ]),
    line: list.line,
    dispose: list.dispose,
    save: list.save,
    attached: list.attached,
    restoreFocus: list.restoreFocus,
  };
}
