// My Likes: the User's Liked Images, newest Like first, in both views. An
// Image un-Liked here leaves the list, and the dock offers to put it back.

import { api } from '../api.js';
import { asImagesPage, lookName } from '../catalogue.js';
import { h } from '../dom.js';
import { imageList } from '../image-list.js';
import { isLiked, onMark, toggleLike } from '../marks.js';

/**
 * The My Likes page: the User's Liked Images in a list of the two views.
 *
 * @param {import('../router.js').Context} context
 * @returns {import('../router.js').Page}
 */
export function likesPage({ restored }) {
  const list = imageList({
    load: async (cursor) => asImagesPage(await api('GET', '/likes', { query: { cursor } })),
    empty: {
      title: 'Nothing Liked yet',
      text: 'Like an Image anywhere on the site and it shows up here, newest first.',
    },
    end: 'That’s every Like.',
    badLink: { href: '/likes', text: 'Open your Likes from the newest' },
    holds: {
      is: isLiked,
      on: (run, signal) => onMark(({ id }) => run(id), signal),
      left: (image) => `${lookName(image)} by ${image.collection.designer.name} left your Likes.`,
      again: 'Like it again',
      restore: (id) => void toggleLike(id),
    },
    restored,
  });

  return {
    title: 'Likes',
    node: h('div', { class: 'page likes' }, [
      h('header', { class: 'head' }, [
        h('h1', { class: 'huge', tabindex: '-1' }, [h('span', { class: 'yours-type' }, ['Likes'])]),
        h('p', { class: 'sub' }, ['Newest Like first. Only you see them.']),
      ]),
      list.node,
    ]),
    line: list.line,
    dispose: list.dispose,
    save: list.save,
    attached: list.attached,
    restoreFocus: list.restoreFocus,
  };
}
