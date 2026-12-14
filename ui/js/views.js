// The two views of a list of Images, Grid and One at a time: the User's choice,
// kept in this browser for every list, and the switch in the dock that makes it.

import { h } from './dom.js';

/** @typedef {'grid' | 'one'} View */

const KEY = 'view';
const EVENT = 'runway:view';

/** What was chosen, for a browser that will not keep it. @type {View} */
let chosen = 'grid';

/** The view every list shows: the one chosen last, in this browser. @returns {View} */
export function currentView() {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored === 'one' || stored === 'grid') chosen = stored;
  } catch {
    // Storage is off: the choice lasts until the page is closed.
  }
  return chosen;
}

/** Chooses a view for every list, and tells the lists. @param {View} view */
export function chooseView(view) {
  chosen = view;
  try {
    localStorage.setItem(KEY, view);
  } catch {
    // Storage is off: see `currentView`.
  }
  dispatchEvent(new CustomEvent(EVENT, { detail: view }));
}

/**
 * Runs `run` with the view whenever it is chosen, for as long as `node` is on
 * the page: once it has been there and is gone, the listener goes too.
 *
 * @param {Node} node
 * @param {(view: View) => void} run
 */
export function onView(node, run) {
  let seen = false;
  /** @param {Event} event */
  const listener = (event) => {
    if (node.isConnected) seen = true;
    else if (seen) return removeEventListener(EVENT, listener);
    run(/** @type {CustomEvent<View>} */ (event).detail);
  };
  addEventListener(EVENT, listener);
}

/**
 * The switch for the dock: a button for each view, the chosen one pressed.
 *
 * @returns {HTMLElement}
 */
export function viewSwitch() {
  /** @type {[View, string][]} */
  const views = [
    ['grid', 'Grid'],
    ['one', 'One at a time'],
  ];
  const buttons = views.map(([view, text]) => {
    const button = h('button', { type: 'button', class: 'btn', 'data-view': view }, [text]);
    button.addEventListener('click', () => chooseView(view));
    return button;
  });
  const node = h('p', { class: 'views', role: 'group', 'aria-label': 'See the Images' }, buttons);

  /** @param {View} view */
  const press = (view) => {
    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(button.dataset.view === view));
    }
  };
  press(currentView());
  onView(node, press);
  return node;
}
