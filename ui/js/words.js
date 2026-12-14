// Pages made of words alone: where no photograph can show (signed out, an
// error, a page that is not there) the title runs along the arc a light leaves
// across a long exposure, with the page's words hanging low and left under it.

import { h, svg } from './dom.js';

let arcs = 0;

/**
 * A title set on the arc. The words are also there for a screen reader.
 *
 * @param {string} text
 * @param {'h1' | 'p'} [tag]
 */
export function curve(text, tag = 'h1') {
  const id = `arc-${++arcs}`;
  const size = Math.min(170, 970 / (text.length * 0.8));
  const picture = svg('svg', {
    viewBox: '0 0 1000 440',
    preserveAspectRatio: 'xMinYMax meet',
    'aria-hidden': 'true',
    focusable: 'false',
  });
  picture.append(svg('path', { id, d: 'M60 400A2000 2000 0 0 1 1000 170', fill: 'none' }));
  // Firefox honours the length on the text, not on its textPath.
  const label = svg('text', {
    'font-size': size.toFixed(1),
    textLength: '900',
    lengthAdjust: 'spacingAndGlyphs',
  });
  const along = svg('textPath', { href: `#${id}` });
  along.textContent = text;
  label.append(along);
  picture.append(label);
  const heading = h(tag, { class: 'curve', tabindex: tag === 'h1' ? '-1' : null }, [
    picture,
    h('span', { class: 'sr' }, [text]),
  ]);
  return heading;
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
 * The page a failed load shows, with a button to try again when that can help.
 *
 * @param {import('./api.js').ApiError} error
 * @param {() => void} retry
 * @returns {import('./router.js').Page}
 */
export function failure(error, retry) {
  const title =
    error.status === 0 || error.status === 502 || error.status === 504
      ? 'No answer'
      : 'Something broke';
  const retryButton = h('button', { type: 'button', class: 'btn go' }, ['Try again']);
  retryButton.addEventListener('click', retry);
  return door(title, [
    h('p', { class: 'lead' }, [saysOf(error)]),
    error.retryable ? h('p', { class: 'acts' }, [retryButton]) : null,
  ]);
}
