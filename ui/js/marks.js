// The marks store: whether each Image is Liked, as the User last set it. It
// shows a change at once, sends the call behind it, and rolls the mark back
// when the call fails. Every view and page reads it, so a mark changed in one
// place is the same everywhere after.

import { api, asApiError } from './api.js';
import { lookName } from './catalogue.js';
import { h } from './dom.js';
import { say } from './frame.js';
import { saysOf } from './words.js';

const EVENT = 'runway:mark';

/** How the User last set each Image, how many calls wait on it, and what the API last confirmed. @type {Map<number, { liked: boolean, calls: number, confirmed: boolean }>} */
const marks = new Map();
/** The Images the site has shown, which the failure message names. @type {Map<number, import('./catalogue.js').ImageItem>} */
const known = new Map();
/** When the User last changed each Image, so an answer the API began before that does not undo it. @type {Map<number, number>} */
const touched = new Map();
/** The call each Image is waiting on, so its calls go in the order the User made them. @type {Map<number, Promise<void>>} */
const queue = new Map();

/**
 * @typedef {object} Mark
 * @property {number} id
 * @property {boolean} liked
 */

/** @param {number} id @param {boolean} liked */
function announce(id, liked) {
  dispatchEvent(new CustomEvent(EVENT, { detail: /** @type {Mark} */ ({ id, liked }) }));
}

/**
 * Takes in Images as the API sent them. What the API says is true again, so it
 * replaces what was remembered, except for an Image whose call is on its way:
 * the User's own change stands until that call is answered. Nor does an answer
 * the API began to give before the User's last change replace that change.
 *
 * @param {import('./catalogue.js').ImageItem[]} images
 * @param {number} [since] When the request that brought them was sent, by `performance.now()`.
 */
export function seen(images, since = Number.POSITIVE_INFINITY) {
  for (const image of images) {
    known.set(image.id, image);
    if ((touched.get(image.id) ?? Number.NEGATIVE_INFINITY) >= since) continue;
    const mark = marks.get(image.id);
    if (!mark || mark.calls === 0) {
      marks.set(image.id, { liked: image.liked, calls: 0, confirmed: image.liked });
    }
  }
}

/**
 * Whether the User Likes an Image, as the User last set it.
 *
 * @param {import('./catalogue.js').ImageItem} image
 */
export function isLiked(image) {
  return marks.get(image.id)?.liked ?? image.liked;
}

/** @param {number} id @param {boolean} liked */
function set(id, liked) {
  const mark = marks.get(id);
  marks.set(id, { liked, calls: mark?.calls ?? 0, confirmed: mark?.confirmed ?? liked });
  announce(id, liked);
}

/**
 * Likes an Image that is not Liked, or un-Likes one that is, at once. The call
 * goes behind it; when it fails the mark goes back and the dock says so.
 *
 * @param {number} id
 * @returns {Promise<void>} Settled once the call is answered; it never rejects.
 */
export function toggleLike(id) {
  const image = known.get(id);
  if (!image) return Promise.resolve();
  const was = isLiked(image);
  const now = !was;
  const mark = marks.get(id) ?? { liked: was, calls: 0, confirmed: was };
  touched.set(id, performance.now());
  marks.set(id, { ...mark, liked: now, calls: mark.calls + 1 });
  announce(id, now);

  const send = async () => {
    /** @type {unknown} */
    let failure;
    try {
      await api(now ? 'PUT' : 'DELETE', `/images/${id}/like`);
    } catch (error) {
      failure = error;
    }
    const current = marks.get(id);
    if (current) {
      current.calls -= 1;
      if (failure === undefined) current.confirmed = now;
    }
    if (failure === undefined) return;
    // Back to what the API last confirmed, unless a later call of the User's is still to answer.
    if (current && current.calls === 0 && current.liked !== current.confirmed) {
      set(id, current.confirmed);
    }
    say(`${lookName(image)} isn’t ${now ? 'Liked' : 'un-Liked'}. ${saysOf(asApiError(failure))}`);
  };
  const done = (queue.get(id) ?? Promise.resolve()).then(send);
  queue.set(id, done);
  return done;
}

/**
 * Runs `run` whenever an Image is Liked or un-Liked, until `signal` aborts.
 *
 * @param {(mark: Mark) => void} run
 * @param {AbortSignal} signal
 */
export function onMark(run, signal) {
  addEventListener(EVENT, (event) => run(/** @type {CustomEvent<Mark>} */ (event).detail), {
    signal,
  });
}

/**
 * The Like button of an Image: pressed when it is Liked.
 *
 * @param {import('./catalogue.js').ImageItem} image
 */
export function likeButton(image) {
  const button = h('button', { type: 'button', class: 'btn like', 'data-like': true });
  paintButton(button, isLiked(image));
  return button;
}

/** @param {Element} button @param {boolean} liked */
function paintButton(button, liked) {
  button.setAttribute('aria-pressed', String(liked));
  button.textContent = liked ? 'Liked' : 'Like';
}

/**
 * Makes the Like buttons under `root` work, and keeps them and the Liked
 * marks as the store says, until `signal` aborts.
 *
 * @param {HTMLElement} root An element whose children carry `data-id`, or that carries it itself.
 * @param {AbortSignal} signal
 */
export function bindLikes(root, signal) {
  root.addEventListener(
    'click',
    (event) => {
      const button = event.target instanceof Element ? event.target.closest('[data-like]') : null;
      const id = Number(button?.closest('[data-id]')?.getAttribute('data-id'));
      if (button && root.contains(button) && id) toggleLike(id);
    },
    { signal },
  );
  onMark(({ id, liked }) => {
    const selector = `[data-id="${id}"]`;
    const items = [...root.querySelectorAll(selector)];
    if (root.matches(selector)) items.push(root);
    for (const item of items) {
      for (const button of item.querySelectorAll('[data-like]')) paintButton(button, liked);
      for (const mark of item.querySelectorAll('.marks')) mark.textContent = liked ? 'Liked' : '';
    }
  }, signal);
}
