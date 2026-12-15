// Pages made of words alone: where no photograph can show (signed out, an
// error, a page that is not there) the title runs along the arc a light leaves
// across a long exposure, with the page's words hanging low and left under it.

import { h, svg } from './dom.js';

/** The picture the title is drawn in, in SVG units. */
const PICTURE = { width: 1000, height: 440 };
/** Where the arc leaves the axis (6% in), and where it meets the right edge. */
const FROM = { x: (PICTURE.width * 6) / 100, y: 400 };
const TO = { x: PICTURE.width, y: 170 };
/** The arc is a piece of a wide circle, so it climbs gently. */
const RADIUS = 2000;
/** The length the title is stretched or squeezed to along the arc. */
const RUN = 900;
/** The largest its letters may be. */
const LARGEST = 170;
/** The room a title may take, and how many em a letter of it takes on average. */
const ROOM = PICTURE.width - 30;
const EM_PER_LETTER = 0.8;

let arcs = 0;

/**
 * The arc as an SVG path: from `FROM` to `TO`, bending upwards.
 *
 * @returns {string}
 */
function arcPath() {
  return `M${FROM.x} ${FROM.y} A${RADIUS} ${RADIUS} 0 0 1 ${TO.x} ${TO.y}`;
}

/**
 * A title set on the arc. The words are also there for a screen reader.
 *
 * @param {string} text
 * @param {'h1' | 'p'} [tag]
 */
export function curve(text, tag = 'h1') {
  const id = `arc-${++arcs}`;
  // Short titles are as large as they may be; long ones shrink to fit the room.
  const size = Math.min(LARGEST, ROOM / (EM_PER_LETTER * Math.max(1, text.length)));

  const along = svg('textPath', { href: `#${id}` }, [text]);
  // Firefox honours the length on the text, not on its textPath.
  const label = svg(
    'text',
    { 'font-size': size.toFixed(1), textLength: String(RUN), lengthAdjust: 'spacingAndGlyphs' },
    [along],
  );
  const picture = svg(
    'svg',
    {
      viewBox: `0 0 ${PICTURE.width} ${PICTURE.height}`,
      preserveAspectRatio: 'xMinYMax meet',
      'aria-hidden': 'true',
      focusable: 'false',
    },
    [svg('path', { id, d: arcPath(), fill: 'none' }), label],
  );
  return h(tag, { class: 'curve', tabindex: tag === 'h1' ? '-1' : null }, [
    picture,
    h('span', { class: 'sr' }, [text]),
  ]);
}

/**
 * A full-height page: the title on the arc above, the words low and to the left.
 *
 * @param {string} title
 * @param {import('./dom.js').Child[]} body
 * @returns {import('./router.js').Page}
 */
export function door(title, body) {
  return {
    title,
    node: h('div', { class: 'door' }, [curve(title), h('div', { class: 'low' }, body)]),
  };
}

/**
 * The words for a failure, as the API's status calls for. 429 names the wait.
 *
 * @param {import('./api.js').ApiError} error
 */
export function saysOf(error) {
  switch (error.status) {
    case 0:
      return 'The site didn’t answer. Check your connection, then try again.';
    case 400:
      return 'This link is wrong: the site can’t read part of it.';
    case 404:
      return 'There’s nothing here: it doesn’t exist, or the catalogue has taken it out.';
    case 429:
      return `Too many tries for now. Wait ${wait(error.retryAfter)}, then try again.`;
    case 502:
      return 'The catalogue isn’t answering right now.';
    case 504:
      return 'The catalogue took too long to answer.';
    default:
      return 'Something went wrong on the site.';
  }
}

/**
 * How long to wait, in the words a person uses.
 *
 * @param {number} seconds
 */
export function wait(seconds) {
  if (seconds > 90) return plural(Math.ceil(seconds / 60), 'minute');
  return plural(Math.max(1, seconds), 'second');
}

/**
 * @param {number} count
 * @param {string} word
 */
function plural(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/**
 * The title of a failure: "No answer" when nothing came back, else "Something broke".
 *
 * @param {number} status
 */
export function failTitle(status) {
  return status === 0 || status === 502 || status === 504 ? 'No answer' : 'Something broke';
}

/**
 * The page a failed load shows, with a button to try again when that can help.
 *
 * @param {import('./api.js').ApiError} error
 * @param {() => void} retry
 * @returns {import('./router.js').Page}
 */
export function failure(error, retry) {
  const title = failTitle(error.status);
  const retryButton = h('button', { type: 'button', class: 'btn go' }, ['Try again']);
  retryButton.addEventListener('click', retry);
  return door(title, [
    h('p', { class: 'lead' }, [saysOf(error)]),
    error.retryable ? h('p', { class: 'acts' }, [retryButton]) : null,
  ]);
}

/** The site's name, which ends every page title. */
export const SITE = 'runway';

/** What stands beside a password being chosen, until the API sends its own words. */
export const PASSWORD_ADVICE =
  'Choose a long password you do not use anywhere else, at least 15 characters; a password manager can make and remember one for you.';

/** What each refusal of a form's field says. */
const FIELD = {
  invalid_email: 'That isn’t an email address the site can use.',
  invalid_display_name: 'A name is 1 to 50 characters.',
  invalid_name: 'A Board’s name is 1 to 100 characters.',
  board_name_taken: 'You already have a Board with that name.',
  invalid_token: 'This link doesn’t work: it’s unknown, used already, or too old.',
  wrong_password: 'That password isn’t right.',
  email_taken: 'That address has an account of its own already.',
  password_too_short: 'That password is too short: it needs at least 15 characters.',
  password_too_long: 'That password is too long: 1024 characters at most.',
  password_too_common:
    'That password is too common, or has turned up in a data breach. Choose another.',
};

/**
 * What a refused form says: the reason for a refused field, otherwise what
 * `saysOf` says for the status. A password that is the User's address says so.
 *
 * @param {import('./api.js').ApiError} error
 */
export function refusalSays(error) {
  if (error.status === 422 || error.status === 400 || error.status === 409) {
    if (error.code === 'password_too_common' && /email/.test(error.message)) {
      return 'A password can’t be your email address, or the part before the @.';
    }
    const text = FIELD[/** @type {keyof typeof FIELD} */ (error.code)];
    if (text) return text;
  }
  return saysOf(error);
}

/**
 * Puts a page where another stood, when what a form did turns it into another
 * page: the title follows and the focus goes to its heading.
 *
 * @param {HTMLElement} current
 * @param {import('./router.js').Page} next
 */
export function replacePage(current, next) {
  current.replaceWith(next.node);
  document.title = `${next.title} · ${SITE}`;
  scrollTo(0, 0);
  /** @type {HTMLElement | null} */ (next.node.querySelector('h1'))?.focus({
    preventScroll: true,
  });
}
