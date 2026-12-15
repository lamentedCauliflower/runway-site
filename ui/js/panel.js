// Panels: a dialog low and to the left, like the dock, that offers choices.
// It is a modal `<dialog>`, so Escape closes it, Tab stays inside it, and the
// page behind waits. Whatever opened it gets the focus back.

import { api, asApiError } from './api.js';
import { asDesigners } from './catalogue.js';
import { h } from './dom.js';
import { saysOf } from './words.js';

/**
 * @typedef {object} Choice
 * @property {string} value What picking it answers with.
 * @property {string} text
 *
 * @typedef {Choice | { head: string }} Entry A choice, or a heading over the choices after it.
 */

/** How many Designers a search lists. */
const FOUND = 10;
/** How long typing pauses before the search runs, in milliseconds. */
const PAUSE_MS = 200;

/**
 * Opens a panel and waits for it to close.
 *
 * @param {object} options
 * @param {string} options.label
 * @param {Node[]} options.content What goes under the heading.
 * @param {HTMLElement | null} options.opener Gets the focus back.
 * @param {string} [options.heading] The heading, when it is not the label.
 * @param {string} [options.closeLabel] The close button's words.
 * @param {string} [options.closeClass] The close button's class.
 * @returns {{ dialog: HTMLDialogElement, closed: Promise<void> }}
 */
export function open({
  label,
  content,
  opener,
  heading = label,
  closeLabel = 'Close',
  closeClass = 'quiet',
}) {
  const close = h('button', { type: 'button', class: closeClass }, [closeLabel]);
  const dialog = h('dialog', { class: 'panel', 'aria-label': label }, [
    h('div', { class: 'inner' }, [
      h('h2', {}, [heading]),
      ...content,
      h('p', { class: 'close' }, [close]),
    ]),
  ]);
  close.addEventListener('click', () => dialog.close());
  // A click on the backdrop is a click on the dialog itself.
  dialog.addEventListener('click', (event) => event.target === dialog && dialog.close());
  document.body.append(dialog);
  const closed = new Promise((resolve) =>
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (opener?.isConnected) opener.focus();
      resolve(undefined);
    }),
  );
  dialog.showModal();
  return { dialog, closed };
}

/**
 * The list of choices, as buttons; the current one is pressed.
 *
 * @param {Entry[]} entries
 * @param {string} current
 * @param {(value: string) => void} pick
 */
function choices(entries, current, pick) {
  const list = h(
    'ul',
    { class: 'choices' },
    entries.map((entry) => {
      if ('head' in entry) return h('li', { class: 'group' }, [entry.head]);
      const button = h(
        'button',
        {
          type: 'button',
          class: 'choice',
          'aria-pressed': String(entry.value === current),
        },
        [entry.text],
      );
      button.addEventListener('click', () => pick(entry.value));
      return h('li', {}, [button]);
    }),
  );
  return list;
}

/**
 * Offers choices and answers with the one picked, or `undefined` when the
 * panel is closed without one.
 *
 * @param {object} panel
 * @param {string} panel.label
 * @param {Entry[]} panel.entries
 * @param {string} panel.current The value that is pressed.
 * @param {HTMLElement | null} panel.opener
 * @returns {Promise<string | undefined>}
 */
export async function choose({ label, entries, current, opener }) {
  /** @type {string | undefined} */
  let picked;
  /** @type {HTMLDialogElement | undefined} */
  let dialog;
  const list = choices(entries, current, (value) => {
    picked = value;
    dialog?.close();
  });
  const panel = open({ label, content: [list], opener });
  dialog = panel.dialog;
  await panel.closed;
  return picked;
}

/**
 * Offers a Designer found by searching: `GET /api/designers?q=`, closest first.
 * Answers with the Designer's id, `''` for any Designer, or `undefined` when
 * the panel is closed without a pick.
 *
 * @param {string | undefined} current The Designer's id that is pressed.
 * @param {HTMLElement | null} opener
 * @returns {Promise<string | undefined>}
 */
export async function chooseDesigner(current, opener) {
  /** @type {string | undefined} */
  let picked;
  /** @type {HTMLDialogElement | undefined} */
  let dialog;
  const input = h('input', {
    id: 'find-designer',
    name: 'q',
    type: 'search',
    autocomplete: 'off',
    placeholder: 'Any part of a name',
  });
  const form = h('form', { class: 'find' }, [
    h('label', { for: 'find-designer' }, ['Find a Designer']),
    input,
  ]);
  const list = h('div', { class: 'found' });
  const pick = (/** @type {string} */ value) => {
    picked = value;
    dialog?.close();
  };

  let latest = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  async function search() {
    const mine = ++latest;
    try {
      const answer = await api('GET', '/designers', { query: { q: input.value.trim() } });
      if (mine !== latest) return;
      const found = asDesigners(answer).slice(0, FOUND);
      list.replaceChildren(
        choices(
          [
            { value: '', text: 'Any Designer' },
            ...found.map((d) => ({ value: String(d.id), text: d.name })),
          ],
          current ?? '',
          pick,
        ),
      );
    } catch (error) {
      if (mine !== latest) return;
      list.replaceChildren(h('p', { class: 'err' }, [saysOf(asApiError(error))]));
    }
  }
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(search, PAUSE_MS);
  });
  // Enter picks the best match, the first Designer.
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearTimeout(timer);
    await search();
    /** @type {HTMLElement | null} */ (list.querySelector('li:nth-child(2) .choice'))?.click();
  });

  const panel = open({ label: 'Designer', content: [form, list], opener });
  dialog = panel.dialog;
  search();
  await panel.closed;
  clearTimeout(timer);
  latest++;
  return picked;
}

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
