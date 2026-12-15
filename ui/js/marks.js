// The marks store: whether each Image is Liked, and which Boards hold it, as
// the User last set them. It shows a change at once, sends the call behind it,
// and rolls the mark back when the call fails. Every view and page reads it, so
// a mark changed in one place is the same everywhere after.

import { api, asApiError } from './api.js';
import { boardName, forgetBoards, myBoards, onBoardNames } from './boards.js';
import { lookName } from './catalogue.js';
import { h } from './dom.js';
import { say } from './frame.js';
import { saysOf } from './words.js';

const EVENT = 'runway:mark';
const SAVE_EVENT = 'runway:save';

/** How the User last set each Image, how many calls wait on it, and what the API last confirmed. @type {Map<number, { liked: boolean, calls: number, confirmed: boolean }>} */
const marks = new Map();
/** The Images the site has shown, which the failure message names. @type {Map<number, import('./catalogue.js').ImageItem>} */
const known = new Map();
/** When the User last changed each Image, so an answer the API began before that does not undo it. @type {Map<number, number>} */
const touched = new Map();
/** The call each Image is waiting on, so its calls go in the order the User made them. @type {Map<number, Promise<void>>} */
const queue = new Map();

/**
 * Whether one Board holds an Image, as the User last set it: how many calls
 * wait on it, what the API last confirmed, and when the User last changed it.
 *
 * @typedef {{ on: boolean, calls: number, confirmed: boolean, touched: number }} SaveMark
 */

/** For each Image, each Board the site knows of it. @type {Map<number, Map<number, SaveMark>>} */
const saves = new Map();
/** The call each Image and Board is waiting on, keyed `image:board`. @type {Map<string, Promise<unknown>>} */
const saveQueue = new Map();

/** Counts the Users the site has had: a call one made is not answered for the next. */
let generation = 0;
/** When the site last let go of a User, by `performance.now()`: an answer to a request sent before it is the last User's. */
let resetAt = Number.NEGATIVE_INFINITY;

/** Another User may sign in: nothing this User liked or Saved, or was shown, is kept, and calls still on their way are let go of. */
export function resetMarks() {
  generation += 1;
  resetAt = performance.now();
  for (const map of [marks, known, touched, queue, saves, saveQueue]) map.clear();
}

/**
 * @typedef {object} Mark
 * @property {number} id
 * @property {boolean} liked
 */

/** @param {number} id @param {boolean} liked */
function announce(id, liked) {
  dispatchEvent(new CustomEvent(EVENT, { detail: /** @type {Mark} */ ({ id, liked }) }));
}

/** @param {number} id */
function announceSave(id) {
  dispatchEvent(new CustomEvent(SAVE_EVENT, { detail: id }));
}

/**
 * Takes in Images as the API sent them. What the API says is true again, so it
 * replaces what was remembered, except for an Image whose call is on its way:
 * the User's own change stands until that call is answered. Nor does an answer
 * the API began to give before the User's last change replace that change.
 *
 * @param {import('./catalogue.js').ImageItem[]} images
 * @param {number} [since] When the request that brought them was sent, by `performance.now()`. An answer to a request sent before the last `resetMarks()` is the last User's, and is let go of.
 */
export function seen(images, since = Number.POSITIVE_INFINITY) {
  if (since < resetAt) return;
  for (const image of images) {
    known.set(image.id, image);
    seenSaves(image, since);
    if (image.board_ids.length) {
      myBoards().catch((error) => {
        console.error('the Boards an Image is on could not be named', error);
      });
    }
    if ((touched.get(image.id) ?? Number.NEGATIVE_INFINITY) >= since) continue;
    const mark = marks.get(image.id);
    if (!mark || mark.calls === 0) {
      marks.set(image.id, { liked: image.liked, calls: 0, confirmed: image.liked });
    }
  }
}

/**
 * Takes in the Boards an Image is on, as the API sent them, keeping what the
 * User has done since, or has a call waiting on.
 *
 * @param {import('./catalogue.js').ImageItem} image
 * @param {number} since
 */
function seenSaves(image, since) {
  /** @type {Map<number, SaveMark>} */
  const next = new Map();
  for (const [board, mark] of saves.get(image.id) ?? []) {
    if (mark.calls > 0 || mark.touched >= since) next.set(board, mark);
  }
  for (const board of image.board_ids) {
    if (!next.has(board)) {
      next.set(board, { on: true, calls: 0, confirmed: true, touched: Number.NEGATIVE_INFINITY });
    }
  }
  saves.set(image.id, next);
}

/**
 * Whether a Board holds an Image, as the User last set it.
 *
 * @param {import('./catalogue.js').ImageItem} image
 * @param {number} board
 */
export function isSaved(image, board) {
  const mine = saves.get(image.id);
  return mine ? (mine.get(board)?.on ?? false) : image.board_ids.includes(board);
}

/**
 * The Boards that hold an Image, as the User last set them.
 *
 * @param {import('./catalogue.js').ImageItem} image
 * @returns {number[]}
 */
export function savedOn(image) {
  const mine = saves.get(image.id);
  if (!mine) return image.board_ids;
  return [...mine].flatMap(([board, mark]) => (mark.on ? [board] : []));
}

/**
 * Saves an Image to a Board that does not hold it, or removes it from one that
 * does, at once. The call goes behind it; when it fails the mark goes back.
 *
 * @param {number} id
 * @param {number} board
 * @returns {Promise<string | undefined>} Settled once the call is answered, with what it says when it failed; it never rejects.
 */
export function toggleSave(id, board) {
  const image = known.get(id);
  if (!image) return Promise.resolve(undefined);
  const user = generation;
  const was = isSaved(image, board);
  const now = !was;
  const mine = saves.get(id) ?? new Map();
  saves.set(id, mine);
  const mark = mine.get(board) ?? { on: was, calls: 0, confirmed: was, touched: 0 };
  mark.on = now;
  mark.calls += 1;
  mark.touched = performance.now();
  mine.set(board, mark);
  forgetBoards();
  announceSave(id);

  const send = async () => {
    // Not sent, nor answered, for a User who has since signed out.
    if (user !== generation) return undefined;
    /** @type {unknown} */
    let failure;
    try {
      await api(now ? 'PUT' : 'DELETE', `/boards/${board}/saves/${id}`);
    } catch (error) {
      failure = error;
    }
    if (user !== generation) return undefined;
    mark.calls -= 1;
    if (failure === undefined) {
      mark.confirmed = now;
      forgetBoards();
      return undefined;
    }
    // Back to what the API last confirmed, unless a later call of the User's is still to answer.
    if (mark.calls === 0 && mark.on !== mark.confirmed) {
      mark.on = mark.confirmed;
      announceSave(id);
    }
    const text = `${lookName(image)} ${now ? 'isn’t on' : 'is still on'} ${boardName(board) ?? 'that Board'}. ${saysOf(asApiError(failure))}`;
    say(text);
    return text;
  };
  const key = `${id}:${board}`;
  const done = (saveQueue.get(key) ?? Promise.resolve()).then(send);
  saveQueue.set(key, done);
  return done;
}

/**
 * Runs `run` whenever an Image is Saved to a Board or removed from one, until `signal` aborts.
 *
 * @param {(id: number) => void} run
 * @param {AbortSignal} signal
 */
export function onSave(run, signal) {
  addEventListener(SAVE_EVENT, (event) => run(/** @type {CustomEvent<number>} */ (event).detail), {
    signal,
  });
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
  const user = generation;
  const was = isLiked(image);
  const now = !was;
  const mark = marks.get(id) ?? { liked: was, calls: 0, confirmed: was };
  touched.set(id, performance.now());
  marks.set(id, { ...mark, liked: now, calls: mark.calls + 1 });
  announce(id, now);

  const send = async () => {
    // Not sent, nor answered, for a User who has since signed out.
    if (user !== generation) return;
    /** @type {unknown} */
    let failure;
    try {
      await api(now ? 'PUT' : 'DELETE', `/images/${id}/like`);
    } catch (error) {
      failure = error;
    }
    if (user !== generation) return;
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
  paintLike(button, isLiked(image));
  return button;
}

/** @param {Element} button @param {boolean} liked */
function paintLike(button, liked) {
  button.setAttribute('aria-pressed', String(liked));
  button.textContent = liked ? 'Liked' : 'Like';
}

/** @param {number} count */
const boardCount = (count) => `${count} Board${count === 1 ? '' : 's'}`;

/**
 * The Save button of an Image: "Save", or the number of Boards that hold it, on yellow.
 * It opens the Save panel.
 *
 * @param {import('./catalogue.js').ImageItem} image
 */
export function saveButton(image) {
  const button = h('button', {
    type: 'button',
    class: 'btn save',
    'data-save': true,
    'aria-haspopup': 'dialog',
  });
  paintSave(button, savedOn(image).length);
  return button;
}

/** @param {Element} button @param {number} count */
function paintSave(button, count) {
  button.classList.toggle('yours', count > 0);
  button.textContent = count ? `On ${boardCount(count)}` : 'Save';
}

/**
 * The line under an Image's details that names its Boards: empty until the
 * site knows each name.
 *
 * @param {import('./catalogue.js').ImageItem} image
 */
export function onLine(image) {
  const names = savedOn(image).map(boardName);
  return names.length && names.every((name) => name !== undefined) ? `On ${names.join(', ')}` : '';
}

/**
 * The words of the mark on a Grid item's corner: "Liked · On 2 Boards".
 *
 * @param {import('./catalogue.js').ImageItem} image
 */
export function marksText(image) {
  const saved = savedOn(image).length;
  return [isLiked(image) && 'Liked', saved > 0 && `On ${boardCount(saved)}`]
    .filter(Boolean)
    .join(' · ');
}

/** @param {Element} item @param {import('./catalogue.js').ImageItem} image */
function paintItem(item, image) {
  for (const button of item.querySelectorAll('[data-like]')) paintLike(button, isLiked(image));
  for (const button of item.querySelectorAll('[data-save]')) {
    paintSave(button, savedOn(image).length);
  }
  for (const mark of item.querySelectorAll('.marks')) mark.textContent = marksText(image);
  for (const line of item.querySelectorAll('.on')) line.textContent = onLine(image);
}

/**
 * Makes the Like and Save buttons under `root` work, and keeps them and the
 * marks as the store says, until `signal` aborts. The Save button opens
 * `openSave` with the Image and the button, which gets the focus back.
 *
 * @param {HTMLElement} root An element whose children carry `data-id`, or that carries it itself.
 * @param {AbortSignal} signal
 * @param {(id: number, opener: HTMLElement) => void} [openSave]
 */
export function bindMarks(root, signal, openSave) {
  root.addEventListener(
    'click',
    (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const like = target?.closest('[data-like]');
      const save = target?.closest('[data-save]');
      const button = like ?? save;
      const id = Number(button?.closest('[data-id]')?.getAttribute('data-id'));
      if (!button || !root.contains(button) || !id) return;
      if (like) toggleLike(id);
      else if (save instanceof HTMLElement) openSave?.(id, save);
    },
    { signal },
  );
  /** @param {number} id */
  const repaint = (id) => {
    const image = known.get(id);
    if (!image) return;
    const selector = `[data-id="${id}"]`;
    const items = [...root.querySelectorAll(selector)];
    if (root.matches(selector)) items.push(root);
    for (const item of items) paintItem(item, image);
  };
  onMark(({ id }) => repaint(id), signal);
  onSave(repaint, signal);
  // A Board's name that arrives late fills the lines that name the Boards.
  onBoardNames(() => {
    for (const item of root.querySelectorAll('[data-id]')) {
      const image = known.get(Number(item.getAttribute('data-id')));
      if (image) paintItem(item, image);
    }
    const id = Number(root.getAttribute('data-id'));
    const image = known.get(id);
    if (image) paintItem(root, image);
  }, signal);
}

/**
 * An Image the site has shown, as the API last gave it.
 *
 * @param {number} id
 */
export function knownImage(id) {
  return known.get(id);
}
