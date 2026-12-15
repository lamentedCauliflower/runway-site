// A Collection: its Designer, Season, Category, Gender and City, its show as
// one long exposure, and its Image Collections by kind, one of which (`?ic=`)
// lists its Images in show order, in either view.

import { api, asApiError } from '../api.js';
import {
  asCollection,
  asImagesPage,
  collectionLine,
  kindName,
  lookName,
  seasonName,
} from '../catalogue.js';
import { h } from '../dom.js';
import { imageList } from '../image-list.js';
import { curve, door, saysOf } from '../words.js';

/**
 * The name of an Image Collection among its Collection's: its kind, numbered
 * when the Collection has several of that kind.
 *
 * @param {{ id: number, kind: string }} set
 * @param {{ id: number, kind: string }[]} sets
 */
function tabName(set, sets) {
  const same = sets.filter((other) => other.kind === set.kind);
  return same.length > 1 ? `${kindName(set.kind)} ${same.indexOf(set) + 1}` : kindName(set.kind);
}

/**
 * The first Images of a show laid over each other, each at 1/(n + 1), so the
 * stack is their mean, as a long exposure of the runway would be. The opacity
 * goes through the CSSOM, never an inline `style` attribute.
 *
 * @param {import('../catalogue.js').ImageItem[]} images
 */
function exposure(images) {
  const first = images[0];
  const last = images[images.length - 1];
  const { kind } = first.image_collection;
  const words = kind === 'runway' ? 'Looks' : kindName(kind);
  const span =
    images.length > 1 ? `${words} ${first.position + 1} to ${last.position + 1}` : lookName(first);
  const layers = images.map((image, i) => {
    const layer = h('img', { src: image.renditions.thumbnail.url, alt: '', decoding: 'async' });
    layer.style.setProperty('opacity', (1 / (i + 1)).toFixed(4));
    return layer;
  });
  const stack = h(
    'div',
    { class: 'stack', role: 'img', 'aria-label': `${span}, laid over each other` },
    layers,
  );
  return h('figure', { class: 'exposure' }, [
    stack,
    h('figcaption', {}, [`${span}, laid over each other`]),
  ]);
}

/** @param {string} text @param {string} title */
function bigWords(title, text) {
  return h('div', { class: 'empty' }, [curve(title, 'p'), h('p', { class: 'text' }, [text])]);
}

/**
 * The Collection page. Its `?ic=` names the Image Collection to list; without
 * it the runway one is, or the first when there is none.
 *
 * @param {import('../router.js').Context} context
 * @returns {Promise<import('../router.js').Page>}
 */
export async function collectionPage({ url, match }) {
  const id = match[1];
  /** @type {import('../catalogue.js').CollectionDetail} */
  let collection;
  try {
    collection = asCollection(await api('GET', `/collections/${id}`));
  } catch (error) {
    const failure = asApiError(error);
    // A Hidden or unknown Collection is the same page as a path that is not there.
    if (failure.status !== 404) throw failure;
    return door('Not found', [
      h('p', { class: 'lead' }, [saysOf(failure)]),
      h('p', { class: 'acts' }, [h('a', { class: 'btn go', href: '/' }, ['Open the Feed'])]),
    ]);
  }

  const { designer, season, image_collections: sets } = collection;
  const asked = url.searchParams.get('ic');
  const chosen = asked ? sets.find((set) => String(set.id) === asked) : undefined;
  const wrong = Boolean(asked) && !chosen;
  const show = chosen ?? sets.find((set) => set.kind === 'runway') ?? sets[0];

  const slot = h('div', { class: 'exposure-slot' });
  const tabs = h(
    'nav',
    { class: 'tabs', 'aria-label': 'Image Collections' },
    sets.map((set) => {
      const link = h('a', { href: `/collections/${collection.id}?ic=${set.id}` }, [
        tabName(set, sets),
      ]);
      if (set === show && !wrong) link.setAttribute('aria-current', 'page');
      return link;
    }),
  );
  const line = collectionLine(collection);
  const head = h('header', { class: 'head split' }, [
    h('div', { class: 'words' }, [
      h('p', { class: 'sub top' }, [
        h('a', { href: `/designers/${designer.id}` }, [designer.name]),
      ]),
      h('h1', { class: 'huge', tabindex: '-1' }, [seasonName(season)]),
      line && h('p', { class: 'sub' }, [line]),
      sets.length > 0 && tabs,
    ]),
    slot,
  ]);

  /** @type {import('../router.js').Page} */
  const page = {
    title: `${designer.name}, ${seasonName(season)}`,
    node: h('div', { class: 'page collection' }, [head]),
  };

  if (wrong) {
    page.node.append(
      h('div', { class: 'empty fail' }, [
        curve('Wrong link', 'p'),
        h('p', { class: 'text' }, [
          'This link is wrong: that Image Collection isn’t one of this Collection’s.',
        ]),
        h('p', { class: 'acts' }, [
          h('a', { class: 'btn', href: `/collections/${collection.id}` }, [
            'Open the Collection without it',
          ]),
        ]),
      ]),
    );
    return page;
  }
  if (!show) {
    page.node.append(
      bigWords('No images', 'The catalogue has no images of this Collection to show.'),
    );
    return page;
  }

  const list = imageList({
    load: async (cursor) =>
      asImagesPage(await api('GET', `/image-collections/${show.id}/images`, { query: { cursor } })),
    empty: {
      title: 'No images',
      text: 'The catalogue has no images of this kind to show.',
    },
    end: show.kind === 'runway' ? 'End of the show.' : 'That’s every Image of this kind.',
    badLink: { href: `/collections/${collection.id}`, text: 'Open the show from its first look' },
    onFirst: (images) => slot.replaceChildren(exposure(images)),
  });
  page.node.append(list.node);
  page.line = list.line;
  page.dispose = list.dispose;
  return page;
}
