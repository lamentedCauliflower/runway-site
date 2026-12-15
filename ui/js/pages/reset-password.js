import { api, asApiError } from '../api.js';
import { h } from '../dom.js';
import { field, message, onSubmit, passwordField } from '../forms.js';
import { hideDock } from '../frame.js';
import { setUser } from '../session.js';
import { door, replacePage } from '../words.js';
import { tokenOf } from './verify-email.js';

/**
 * `/reset-password` asks for the address; `/reset-password#token=…` sets the
 * new password.
 *
 * @param {import('../router.js').Context} context
 * @returns {import('../router.js').Page}
 */
export function resetPasswordPage({ url }) {
  const token = tokenOf(url);
  return token ? newPasswordPage(token) : askPage();
}

/** @returns {import('../router.js').Page} */
function askPage() {
  const email = field('Your account’s email address', {
    type: 'email',
    name: 'email',
    autocomplete: 'email',
    required: true,
  });
  const msg = message();
  const form = h('form', { class: 'f-reset' }, [
    ...email.nodes,
    h('p', { class: 'acts' }, [
      h('button', { class: 'btn go', type: 'submit' }, ['Send me a link']),
    ]),
    msg.node,
  ]);
  onSubmit(form, msg, async () => {
    const address = email.input.value.trim();
    await api('POST', '/password-reset', { body: { email: address } });
    msg.say(
      `If ${address} has an account, a mail with a link is on its way. The link works for an hour.`,
    );
  });
  return door('Forgotten password', [
    form,
    h('p', { class: 'links' }, [h('a', { href: '/sign-in' }, ['Sign in'])]),
  ]);
}

/**
 * @param {string} token
 * @returns {import('../router.js').Page}
 */
function newPasswordPage(token) {
  const password = passwordField('New password', 'new-password', { advise: true });
  const msg = message();
  const form = h('form', { class: 'f-new-password' }, [
    ...password.nodes,
    h('p', { class: 'acts' }, [
      h('button', { class: 'btn go', type: 'submit' }, ['Set the password']),
    ]),
    msg.node,
  ]);
  const page = door('New password', [form]);

  onSubmit(
    form,
    msg,
    async () => {
      try {
        await api('POST', '/password-reset/confirm', {
          body: { token, new_password: password.input.value },
        });
      } catch (error) {
        const refusal = asApiError(error);
        if (refusal.code !== 'invalid_token') throw refusal;
        replacePage(
          page.node,
          door('Link not valid', [
            h('p', { class: 'lead' }, [
              'This link doesn’t work: it’s unknown, used already, or more than an hour old.',
            ]),
            h('p', { class: 'acts' }, [
              h('a', { class: 'btn go', href: '/reset-password' }, ['Ask for a new one']),
            ]),
          ]),
        );
        return;
      }
      // The token is spent, and every session has ended, this one too.
      history.replaceState(null, '', '/reset-password');
      setUser(null);
      hideDock();
      replacePage(
        page.node,
        door('Password set', [
          h('p', { class: 'lead' }, [
            'Your password is changed, and every session has ended, here and elsewhere. Sign in with the new one.',
          ]),
          h('p', { class: 'acts' }, [h('a', { class: 'btn go', href: '/sign-in' }, ['Sign in'])]),
        ]),
      );
    },
    (refusal) => {
      if (refusal.code.startsWith('password_')) password.refuse(refusal);
    },
  );
  return page;
}
