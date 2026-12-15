// A small Cover for a row: the Image that stands for a Designer or a Collection.

import { h } from './dom.js';

/**
 * The Cover as a thumbnail, or the words "No image to show" when there is none.
 * The row's own words name it, so the picture carries no alt text.
 *
 * @param {import('./catalogue.js').ImageItem | null} cover
 */
export function thumb(cover) {
  if (!cover) return h('span', { class: 'thumb none' }, ['No image to show']);
  const { url, width, height } = cover.renditions.thumbnail;
  return h('span', { class: 'thumb' }, [
    h('img', {
      class: 'fill',
      src: url,
      width: String(width),
      height: String(height),
      alt: '',
      loading: 'lazy',
      decoding: 'async',
    }),
  ]);
}
