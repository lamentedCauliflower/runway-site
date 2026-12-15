// Form pieces shared by the account pages.

import { asApiError } from './api.js';
import { h } from './dom.js';
import { PASSWORD_ADVICE, refusalSays } from './words.js';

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
 * A password field with the choice to see what is typed: the one field every
 * page that asks for a password uses. It works with password managers,
 * autofill and paste, and offers Show / Hide.
 *
 * With `advise`, the guidance sits beside it (the site's own until the API
 * sends its words with a refusal), for a password that is being chosen.
 *
 * @param {string} label
 * @param {string} autocomplete `current-password` or `new-password`.
 * @param {{ advise?: boolean, name?: string }} [options] `name` is the input's name.
 */
export function passwordField(label, autocomplete, { advise = false, name = 'password' } = {}) {
  const { input, nodes } = field(label, {
    type: 'password',
    name,
    autocomplete,
    required: true,
  });
  const guide = advise ? h('small', { class: 'guide', id: `${input.id}-guide` }) : null;
  if (guide) {
    guide.textContent = PASSWORD_ADVICE;
    input.setAttribute('aria-describedby', guide.id);
  }
  const show = h('button', { type: 'button', class: 'btn', 'aria-pressed': 'false' }, ['Show']);
  show.addEventListener('click', () => {
    const shown = input.type === 'password';
    input.type = shown ? 'text' : 'password';
    show.setAttribute('aria-pressed', String(shown));
    show.textContent = shown ? 'Hide' : 'Show';
  });
  input.addEventListener('input', () => input.removeAttribute('aria-invalid'));
  const [labelNode] = nodes;
  return {
    input,
    nodes: [labelNode, h('div', { class: 'row-in' }, [input, show]), guide],
    /**
     * Marks the password as refused: the guidance the API sent replaces ours,
     * and the focus returns to the field.
     *
     * @param {import('./api.js').ApiError} error
     */
    refuse(error) {
      input.setAttribute('aria-invalid', 'true');
      if (guide && error.guidance) guide.textContent = error.guidance;
      input.focus();
    },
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

/**
 * Runs a form's submit: the button waits while `run` works, and a refusal that
 * `run` does not catch says why on the form's line.
 *
 * @param {HTMLFormElement} form
 * @param {{ say: (text: string, isError?: boolean) => void }} msg
 * @param {() => Promise<void>} run
 * @param {(error: import('./api.js').ApiError) => void} [onRefused]
 */
export function onSubmit(form, msg, run, onRefused) {
  const button = form.querySelector('button[type="submit"]');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (button instanceof HTMLButtonElement) button.disabled = true;
    msg.say('');
    try {
      await run();
    } catch (error) {
      const refusal = asApiError(error);
      msg.say(refusalSays(refusal), true);
      onRefused?.(refusal);
    } finally {
      if (button instanceof HTMLButtonElement) button.disabled = false;
    }
  });
}
