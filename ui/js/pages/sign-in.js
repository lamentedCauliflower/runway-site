import { api } from '../api.js';
import { h } from '../dom.js';
import { field, message, passwordField } from '../forms.js';
import { navigate, safeNext } from '../router.js';
import { signIn } from '../session.js';
import { door, saysOf } from '../words.js';

let notice = '';

/**
 * Sets a sentence the next sign-in page opens with, such as why the User is there.
 *
 * @param {string} text
 */
export function setNotice(text) {
  notice = text;
}

/** What each refusal of sign-in says. 429 and a site that does not answer say it in `saysOf`. */
const REFUSED = {
  invalid_credentials: 'Wrong email or password.',
  user_disabled: 'This account is Disabled. Ask the person who runs the site.',
  email_not_verified:
    'This address isn’t verified yet. Follow the link in the mail sent when you signed up, or ask for a new one.',
};

/**
 * @param {import('../router.js').Context} context
 * @returns {import('../router.js').Page}
 */
export function signInPage({ url }) {
  const next = safeNext(url.searchParams.get('next'));
  const said = notice;
  notice = '';

  const email = field('Email address', {
    type: 'email',
    name: 'email',
    autocomplete: 'username',
    required: true,
  });
  const password = passwordField('Password', 'current-password');
  const msg = message();
  const submit = h('button', { class: 'btn go', type: 'submit' }, ['Sign in']);
  const form = h('form', { class: 'f-sign-in' }, [
    ...email.nodes,
    ...password.nodes,
    h('p', { class: 'acts' }, [submit]),
    msg.node,
  ]);
  const resend = h('div', { class: 'resend' });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    submit.disabled = true;
    msg.say('');
    resend.replaceChildren();
    try {
      await signIn(email.input.value.trim(), password.input.value);
      navigate(next, { replace: true });
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && 'status' in error)) throw error;
      const refusal = /** @type {import('../api.js').ApiError} */ (error);
      const text = REFUSED[/** @type {keyof typeof REFUSED} */ (refusal.code)];
      msg.say(
        refusal.status === 429 || refusal.status === 0 || !text ? saysOf(refusal) : text,
        true,
      );
      if (refusal.code === 'email_not_verified')
        resend.replaceChildren(resendForm(email.input.value.trim()));
    } finally {
      submit.disabled = false;
    }
  });

  return {
    ...door('Sign in', [
      said ? h('p', { class: 'msg', role: 'status' }, [said]) : null,
      h('p', { class: 'lead' }, ['The catalogue opens only to signed-in accounts.']),
      form,
      resend,
      h('p', { class: 'links' }, [
        h('a', { href: '/reset-password' }, ['Forgot the password?']),
        ' · ',
        h('a', { href: '/sign-up' }, ['Make an account']),
      ]),
    ]),
  };
}

/**
 * The offer to send the verification mail again.
 *
 * @param {string} address
 */
function resendForm(address) {
  const msg = message();
  const button = h('button', { class: 'btn', type: 'button' }, [
    'Send the verification mail again',
  ]);
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await api('POST', '/verify-email/resend', { body: { email: address } });
      msg.say(
        `If ${address} has an account waiting to be verified, a new link is on its way. It works for 24 hours.`,
      );
    } catch (error) {
      msg.say(saysOf(/** @type {import('../api.js').ApiError} */ (error)), true);
    } finally {
      button.disabled = false;
    }
  });
  return h('div', { class: 'acts' }, [button, msg.node]);
}
