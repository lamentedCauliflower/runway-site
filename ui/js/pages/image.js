// An Image's page: the Image at full size with its Designer, Collection and
// the rest of what it is, and the rest of its show below, in order.

import { api, asApiError } from '../api.js';
import { altText, asImage, asImagesPage, seasonName, showName } from '../catalogue.js';
import { h } from '../dom.js';
import { imageList } from '../image-list.js';
import { bindMarks, seen } from '../marks.js';
import { openSave } from '../save-panel.js';
import { frame } from '../one-at-a-time.js';
import { door } from '../words.js';

/** The page for an Image that does not exist, or that the catalogue has Hidden. */
function noSuchImage() {
  return door('Not found', [
    h('p', { class: 'lead' }, [
      'There’s no such Image: it doesn’t exist, or the catalogue has taken it out.',
    ]),
    h('p', { class: 'acts' }, [h('a', { class: 'btn go', href: '/' }, ['Open the Feed'])]),
  ]);
}

/**
 * The Image page: its full Rendition, its details and its show.
 *
 * @param {import('../router.js').Context} context
 * @returns {Promise<import('../router.js').Page>}
 */
export async function imagePage({ match }) {
  const id = match[1];
  let image;
  const sent = performance.now();
  try {
    image = asImage(await api('GET', `/images/${id}`));
  } catch (error) {
    if (asApiError(error).status === 404) return noSuchImage();
    throw error;
  }

  seen([image], sent);
  const { collection, image_collection: show } = image;
  const kind = showName(image);
  const list = imageList({
    load: async (cursor) =>
      asImagesPage(await api('GET', `/image-collections/${show.id}/images`, { query: { cursor } })),
    current: image.id,
    empty: { title: 'Nothing else', text: 'The catalogue shows no other Image of this set.' },
    end: show.kind === 'runway' ? 'End of the show.' : 'That’s every Image of this kind.',
    badLink: { href: `/images/${image.id}`, text: 'Open the show from its first look' },
  });

  const life = new AbortController();
  const big = frame(image, true);
  bindMarks(big, life.signal, openSave);

  return {
    title: altText(image),
    node: h('div', { class: 'page image' }, [
      h('h1', { class: 'sr', tabindex: '-1' }, [altText(image)]),
      big,
      h('h2', { class: 'show-head' }, [
        `The ${kind}, in order: `,
        h('a', { href: `/collections/${collection.id}?ic=${show.id}` }, [
          `${collection.designer.name}, ${seasonName(collection.season)}`,
        ]),
      ]),
      list.node,
    ]),
    line: list.line,
    dispose() {
      life.abort();
      list.dispose();
    },
  };
}
