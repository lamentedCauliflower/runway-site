// A Designer: its name and Cover, its Collections newest Season first, and the
// way to see every one of its Images in the Feed.

import { ApiError, get } from '../api.js';
import { altText, asDesigner, collectionLine, seasonName } from '../catalogue.js';
import { h } from '../dom.js';
import { thumb } from '../thumb.js';
import { door } from '../words.js';

/**
 * @param {number} count
 */
const collectionsWord = (count) => `${count} ${count === 1 ? 'Collection' : 'Collections'}`;

/**
 * The page for a Designer that is not there: it does not exist, or the
 * catalogue has Hidden it.
 */
function notFound() {
  return door('Not found', [
    h('p', { class: 'lead' }, [
      'There’s no such Designer: it doesn’t exist, or the catalogue has taken it out.',
    ]),
    h('p', { class: 'acts' }, [
      h('a', { class: 'btn go', href: '/designers' }, ['Open the Designers']),
    ]),
  ]);
}

/**
 * A Designer's page.
 *
 * @param {import('../router.js').Context} context
 * @returns {Promise<import('../router.js').Page>}
 */
export async function designerPage({ match }) {
  const asked = match[1];
  /** @type {import('../catalogue.js').Designer} */
  let designer;
  try {
    designer = asDesigner(await get(`/designers/${asked}`));
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return notFound();
    throw error;
  }
  // An id merged into another Designer answers with the one it became.
  if (String(designer.id) !== asked) history.replaceState(null, '', `/designers/${designer.id}`);

  const everyImage = `/?${new URLSearchParams({ designer: String(designer.id), kind: 'all', order: 'newest' })}`;
  const { cover } = designer;
  const thumbnail = cover?.renditions.thumbnail;

  const node = h('div', { class: 'page designer' }, [
    h('header', { class: 'head split' }, [
      h('div', { class: 'words' }, [
        h('h1', { class: 'huge', tabindex: '-1' }, [designer.name]),
        h('p', { class: 'sub' }, [
          `${collectionsWord(designer.collections.length)}, newest first. `,
          h('a', { href: everyImage }, [`See every image of ${designer.name} in the Feed`]),
        ]),
      ]),
      cover &&
        thumbnail &&
        h('a', { class: 'cover', href: `/images/${cover.id}` }, [
          h('img', {
            src: thumbnail.url,
            width: String(thumbnail.width),
            height: String(thumbnail.height),
            alt: altText(cover),
          }),
        ]),
    ]),
    h(
      'ol',
      { class: 'collections' },
      designer.collections.map((collection) =>
        h('li', {}, [
          h('a', { class: 'row', href: `/collections/${collection.id}` }, [
            thumb(collection.cover),
            h('span', {}, [
              h('span', { class: 'season' }, [seasonName(collection.season)]),
              h('span', { class: 'small' }, [collectionLine(collection)]),
            ]),
          ]),
        ]),
      ),
    ),
  ]);
  return { title: designer.name, node };
}
