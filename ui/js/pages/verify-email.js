import { api, asApiError } from '../api.js';
import { h } from '../dom.js';
import { field, message, onSubmit } from '../forms.js';
import { door } from '../words.js';

/**
 * The token a mail's link carries after `#token=`. It stays in the fragment,
 * which the browser never sends, and in the POST body.
 *
 * @param {URL} url
 * @returns {string}
 */
export function tokenOf(url) {
  return new URLSearchParams(url.hash.slice(1)).get('token') ?? '';
}

/**
 * Asks for the verification mail again.
 *
 * @returns {HTMLFormElement}
 */
function resendForm() {
  const email = field('Send the verification link again to', {
    type: 'email',
    name: 'email',
    autocomplete: 'email',
    required: true,
  });
  const msg = message();
  const form = h('form', { class: 'f-resend' }, [
    ...email.nodes,
    h('p', { class: 'acts' }, [h('button', { class: 'btn', type: 'submit' }, ['Send it'])]),
    msg.node,
  ]);
  onSubmit(form, msg, async () => {
    const address = email.input.value.trim();
    await api('POST', '/verify-email/resend', { body: { email: address } });
    msg.say(
      `If ${address} has an account waiting to be verified, a new link is on its way. It works for 24 hours.`,
    );
  });
  return form;
}

/**
 * Verifies the address the link names, as soon as the page opens.
 *
 * @param {import('../router.js').Context} context
 * @returns {Promise<import('../router.js').Page>}
 */
export async function verifyEmailPage({ url }) {
  const token = tokenOf(url);
  if (!token) {
    return door('No link', [
      h('p', { class: 'lead' }, ['This page needs the link from your verification mail.']),
      resendForm(),
    ]);
  }
  try {
    await api('POST', '/verify-email', { body: { token } });
  } catch (error) {
    const refusal = asApiError(error);
    if (refusal.code !== 'invalid_token') throw refusal;
    return door('Link not valid', [
      h('p', { class: 'lead' }, [
        'This link doesn’t work: it’s unknown, used already, or more than 24 hours old.',
      ]),
      resendForm(),
    ]);
  }
  // The token is spent: it leaves the address bar and the history.
  history.replaceState(null, '', '/verify-email');
  return door('Verified', [
    h('p', { class: 'lead' }, ['Your address is verified. You can sign in now.']),
    h('p', { class: 'acts' }, [h('a', { class: 'btn go', href: '/sign-in' }, ['Sign in'])]),
  ]);
}
