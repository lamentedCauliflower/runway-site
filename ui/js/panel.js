// A panel low and to the left, like the dock, over a dimmed page: a native
// modal dialog, so the focus stays inside it and Escape closes it.

import { h } from './dom.js';

/**
 * Asks the User to confirm something that cannot be undone. The safe choice has
 * the focus.
 *
 * @param {object} words
 * @param {string} words.title
 * @param {string} words.text
 * @param {string} words.yes The button that goes ahead.
 * @param {string} words.no The button that keeps things as they are.
 * @returns {Promise<boolean>} Whether the User went ahead.
 */
export function confirmPanel({ title, text, yes, no }) {
  return new Promise((resolve) => {
    const yesButton = h('button', { type: 'button', class: 'btn go' }, [yes]);
    const noButton = h('button', { type: 'button', class: 'btn' }, [no]);
    const heading = h('h2', { id: 'panel-title' }, [title]);
    const dialog = h('dialog', { class: 'panel', 'aria-labelledby': heading.id }, [
      h('div', { class: 'inner' }, [
        heading,
        h('p', {}, [text]),
        h('p', { class: 'acts' }, [yesButton, noButton]),
      ]),
    ]);
    let went = false;
    yesButton.addEventListener('click', () => {
      went = true;
      dialog.close();
    });
    noButton.addEventListener('click', () => dialog.close());
    // A click on the dimmed page, outside the panel, closes it.
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(went);
    });
    document.body.append(dialog);
    dialog.showModal();
    noButton.focus();
  });
}
