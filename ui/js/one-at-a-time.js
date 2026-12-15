// One at a time: one full-size Image after another. Each Image's space is
// reserved from its full Rendition's size, and its thumbnail shows behind it,
// counting, until the full Rendition has come.

import { altText, lookName, placeLine, seasonName } from './catalogue.js';
import { h } from './dom.js';
import { timer } from './loading.js';
import { bindMarks, likeButton, onLine, saveButton } from './marks.js';
import { openSave } from './save-panel.js';

/**
 * One Image, full size. Alone, as on the Image's own page, it loads at once,
 * counts while it does, and links to the full photograph, not to its page.
 *
 * @param {import('./catalogue.js').ImageItem} image
 * @param {boolean} [alone]
 */
export function frame(image, alone = false) {
  const { thumbnail, full } = image.renditions;
  const { designer, season } = image.collection;
  const picture = h('img', {
    src: full.url,
    width: String(full.width),
    height: String(full.height),
    alt: altText(image),
    loading: alone ? null : 'lazy',
    decoding: 'async',
  });
  const pic = alone
    ? h(
        'a',
        {
          class: 'pic',
          href: full.url,
          target: '_blank',
          rel: 'noopener',
          title: 'Open the full photograph',
        },
        [picture],
      )
    : h('a', { class: 'pic', href: `/images/${image.id}` }, [picture]);
  // The thumbnail is the picture's ground until the full Rendition covers it.
  pic.style.setProperty('background-image', `url(${JSON.stringify(thumbnail.url)})`);
  picture.addEventListener('load', () => {
    article.querySelector('.timer')?.remove();
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) picture.classList.add('in');
  });
  picture.addEventListener('animationend', () => picture.classList.remove('in'));
  picture.addEventListener('error', () => {
    article.querySelector('.timer')?.remove();
    pic.classList.add('broken');
  });

  const article = h(
    'article',
    { class: alone ? 'frame big' : 'frame', 'data-id': String(image.id) },
    [
      pic,
      h('div', { class: 'data' }, [
        h('p', { class: 'marker' }, [lookName(image)]),
        h('p', { class: 'who' }, [h('a', { href: `/designers/${designer.id}` }, [designer.name])]),
        h('p', { class: 'when' }, [
          h('a', { href: `/collections/${image.collection.id}` }, [seasonName(season)]),
        ]),
        h('p', { class: 'small' }, [placeLine(image)]),
        h('p', { class: 'acts' }, [likeButton(image), saveButton(image)]),
        h('p', { class: 'on' }, [onLine(image)]),
      ]),
    ],
  );
  article.style.setProperty('--r', String(full.width / full.height));
  if (alone) article.append(timer());
  return article;
}

/** A list of Images one at a time that is not yet in the page: add Images to it, and put `node` on the page. */
export function createOneAtATime() {
  const node = h('div', { class: 'items one' });
  const life = new AbortController();
  bindMarks(node, life.signal, openSave);

  // A frame counts its seconds once it is near enough for its full Rendition to
  // be on its way, not from the moment it was made.
  const near = new IntersectionObserver(
    (seen) => {
      for (const entry of seen) {
        if (!entry.isIntersecting) continue;
        near.unobserve(entry.target);
        const picture = /** @type {HTMLImageElement | null} */ (
          entry.target.querySelector('.pic img')
        );
        if (!picture || picture.complete) continue;
        entry.target.append(timer());
      }
    },
    { rootMargin: '400px 0px' },
  );

  return {
    node,
    /** @param {import('./catalogue.js').ImageItem[]} images */
    add(images) {
      const nodes = images.map((image) => frame(image));
      node.append(...nodes);
      for (const frameNode of nodes) near.observe(frameNode);
    },
    /**
     * Takes an Image out.
     *
     * @param {number} id
     */
    remove(id) {
      node.querySelector(`[data-id="${id}"]`)?.remove();
    },
    /**
     * Puts an Image back at a place in the list.
     *
     * @param {import('./catalogue.js').ImageItem} image
     * @param {number} index
     */
    put(image, index) {
      const made = frame(image);
      node.insertBefore(made, node.children[index] ?? null);
      near.observe(made);
    },
    /**
     * Draws that many ghosts after the Images, in place of any it drew before.
     *
     * @param {number} count
     */
    ghosts(count) {
      for (const ghost of node.querySelectorAll('.ghost')) ghost.remove();
      node.append(...Array.from({ length: count }, () => h('div', { class: 'ghost' })));
    },
    /** Frames are sized by CSS, so there is nothing to lay out. */
    attached() {},
    /** Stops watching the page and lets go of the Images: the view is not used again. */
    dispose() {
      life.abort();
      near.disconnect();
      node.replaceChildren();
    },
    /** Takes every Image out. */
    clear() {
      near.disconnect();
      node.replaceChildren();
    },
  };
}
