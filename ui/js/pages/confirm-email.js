import { api, asApiError, isRecord } from '../api.js';
import { h } from '../dom.js';
import { currentUser, setUser } from '../session.js';
import { door } from '../words.js';
import { tokenOf } from './verify-email.js';

/**
 * `/confirm-email#token=…`: the link in the mail sent to the new address. The
 * router has already sent a signed-out User to sign-in and brought them back
 * here with the token still in the address.
 *
 * @param {import('../router.js').Context} context
 * @returns {Promise<import('../router.js').Page>}
 */
export async function confirmEmailPage({ url }) {
  const token = tokenOf(url);
  if (!token) {
    return door('No link', [
      h('p', { class: 'lead' }, [
        'This page needs the link from the mail sent to your new address.',
      ]),
    ]);
  }
  const account = h('a', { href: '/account' }, ['your account']);
  try {
    const changed = await api('POST', '/me/email/confirm', { body: { token } });
    const address = addressOf(changed);
    // The token is spent: it leaves the address bar and the history.
    history.replaceState(null, '', '/confirm-email');
    const user = currentUser();
    if (user && address) setUser({ ...user, email: address });
    return door('Address changed', [
      h('p', { class: 'lead' }, [
        address
          ? `Your account’s address is now ${address}.`
          : 'Your account’s address is changed.',
      ]),
      h('p', { class: 'acts' }, [h('a', { class: 'btn go', href: '/account' }, ['Your account'])]),
    ]);
  } catch (error) {
    const refusal = asApiError(error);
    if (refusal.code === 'email_taken') {
      return door('Address taken', [
        h('p', { class: 'lead' }, [
          `That address has an account of its own now, so yours can’t move to it. Your address stays ${currentUser()?.email ?? 'as it is'}.`,
        ]),
        h('p', { class: 'links' }, [account, '.']),
      ]);
    }
    if (refusal.code !== 'invalid_token') throw refusal;
    return door('Link not valid', [
      h('p', { class: 'lead' }, [
        'This link doesn’t work: it’s unknown, used already, more than 24 hours old, or for another account. Ask for a new one from ',
        account,
        '.',
      ]),
    ]);
  }
}

/**
 * The address the API says the account now has.
 *
 * @param {unknown} data
 * @returns {string}
 */
function addressOf(data) {
  const email = isRecord(data) ? data.email : undefined;
  return typeof email === 'string' ? email : '';
}
