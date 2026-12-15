// The site's frame: the dock at the bottom left, with the places, Sign out and
// the status line for messages.

import { h, must } from './dom.js';

const dock = must('#dock');
const status = must('.status', dock);
const me = must('.me', dock);
const line = must('.line', dock);

/** Shows the dock for a signed-in User, or hides it. @param {string | null} displayName */
export function showDock(displayName) {
  dock.hidden = displayName === null;
  me.textContent = displayName;
  document.documentElement.style.setProperty('--dock-h', `${dock.offsetHeight}px`);
}

/**
 * Marks the place the User is at.
 *
 * @param {string} pathname
 */
export function markPlace(pathname) {
  for (const link of dock.querySelectorAll('.places a')) {
    const href = link.getAttribute('href') ?? '';
    const here = pathname === href || (href !== '/' && pathname.startsWith(`${href}/`));
    if (here) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

/**
 * Says something on the status line, with an action if there is one.
 *
 * @param {string} text
 * @param {{ label: string, run: () => void }} [action]
 */
export function say(text, action) {
  /** @type {(string | HTMLElement)[]} */
  const children = [text];
  if (action) {
    const button = h('button', { type: 'button', class: 'btn' }, [action.label]);
    button.addEventListener('click', action.run);
    children.push(button);
  }
  status.replaceChildren(...children);
}

/** Clears the status line. */
export function hush() {
  status.replaceChildren();
}

/** @type {string | null} */
let waiting = null;

/**
 * Says something once the page the User is going to is on screen, which
 * clears the line as it arrives.
 *
 * @param {string} text
 */
export function sayOnArrival(text) {
  waiting = text;
}

/** The page has changed: clears the status line, then says what waited for it. */
export function arrive() {
  hush();
  if (waiting !== null) say(waiting);
  waiting = null;
}

/**
 * Puts a page's own line above the places, or clears it.
 *
 * @param {Node | null} node
 */
export function setLine(node) {
  line.replaceChildren(...(node ? [node] : []));
  document.documentElement.style.setProperty('--dock-h', `${dock.offsetHeight}px`);
}

/** @param {() => void} run What Sign out does. */
export function onSignOut(run) {
  must('.sign-out', dock).addEventListener('click', run);
}

/** Hides the dock, for a User whose session has just ended. */
export function hideDock() {
  showDock(null);
}
