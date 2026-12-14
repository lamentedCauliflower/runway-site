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
  const show = h('button', { type: 'button', class: 'btn', 'aria-pressed': 'false' }, ['Show']);
  show.addEventListener('click', () => {
    const shown = input.type === 'password';
    input.type = shown ? 'text' : 'password';
    show.setAttribute('aria-pressed', String(shown));
    show.textContent = shown ? 'Hide' : 'Show';
  });
  const [labelNode] = nodes;
  return { input, nodes: [labelNode, h('div', { class: 'row-in' }, [input, show])] };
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
