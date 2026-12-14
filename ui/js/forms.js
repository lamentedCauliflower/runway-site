// Form pieces shared by the account pages.

import { h } from './dom.js';

let fields = 0;

/**
 * A label and its input.
 *
 * @param {string} label
 * @param {Record<string, string | boolean>} attributes The input's.
 */
export function field(label, attributes) {
  const id = `field-${++fields}`;
  const input = h('input', { id, ...attributes });
  return { input, nodes: [h('label', { for: id }, [label]), input] };
}

/**
 * A password field with the choice to see what is typed.
 *
 * @param {string} label
 * @param {string} autocomplete `current-password` or `new-password`.
 */
export function passwordField(label, autocomplete) {
  const { input, nodes } = field(label, {
    type: 'password',
    name: 'password',
    autocomplete,
    required: true,
  });
  const show = h('input', { type: 'checkbox', id: `show-${input.id}`, class: 'show-box' });
  show.addEventListener('change', () => {
    input.type = show.checked ? 'text' : 'password';
  });
  return {
    input,
    nodes: [
      ...nodes,
      h('p', { class: 'show' }, [show, h('label', { for: show.id }, ['Show password'])]),
    ],
  };
}

/**
 * The line a form says what happened on. Errors are announced.
 *
 * @returns {{ node: HTMLElement, say: (text: string, isError?: boolean) => void }}
 */
export function message() {
  const node = h('p', { class: 'msg', role: 'alert' });
  return {
    node,
    say(text, isError = false) {
      node.className = isError ? 'msg err' : 'msg';
      node.textContent = text;
    },
  };
}
