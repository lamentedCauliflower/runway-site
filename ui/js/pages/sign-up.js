import { api } from '../api.js';
import { h } from '../dom.js';
import { field, message, onSubmit, passwordField } from '../forms.js';
import { door, replacePage } from '../words.js';

/**
 * Sign-up: an address, a Display name and a password. Whatever the address, the
 * answer is the same: a mail is on its way.
 *
 * @returns {import('../router.js').Page}
 */
export function signUpPage() {
  const email = field('Email address', {
    type: 'email',
    name: 'email',
    autocomplete: 'email',
    required: true,
  });
  const name = field('Your name', {
    name: 'display_name',
    autocomplete: 'nickname',
    required: true,
    maxlength: '50',
  });
  const nameGuide = h('small', { class: 'guide', id: 'sign-up-name-guide' }, [
    'The site greets you by it. Only you ever see it.',
  ]);
  name.input.setAttribute('aria-describedby', nameGuide.id);
  const password = passwordField('Password', 'new-password', { advise: true });
  const msg = message();
  const form = h('form', { class: 'f-sign-up' }, [
    ...email.nodes,
    ...name.nodes,
    nameGuide,
    ...password.nodes,
    h('p', { class: 'acts' }, [h('button', { class: 'btn go', type: 'submit' }, ['Sign up'])]),
    msg.node,
  ]);

  const page = door('Make an account', [
    form,
    h('p', { class: 'links' }, ['Have an account? ', h('a', { href: '/sign-in' }, ['Sign in'])]),
  ]);

  onSubmit(
    form,
    msg,
    async () => {
      const address = email.input.value.trim();
      await api('POST', '/sign-up', {
        body: {
          email: address,
          display_name: name.input.value.trim(),
          password: password.input.value,
        },
      });
      replacePage(page.node, checkYourMail(address));
    },
    (refusal) => {
      if (refusal.code.startsWith('password_')) password.refuse(refusal);
    },
  );
  return page;
}

/**
 * What the User is told once the form is accepted: it never says whether the
 * address has an account.
 *
 * @param {string} address
 * @returns {import('../router.js').Page}
 */
function checkYourMail(address) {
  return door('Check your mail', [
    h('p', { class: 'lead' }, [`A mail is on its way to ${address}.`]),
    h('p', {}, [
      'If the address is new here, the mail has a link that verifies it, good for 24 hours; follow it, then sign in. If the address already has an account, the mail says so instead.',
    ]),
    h('p', { class: 'links' }, [h('a', { href: '/sign-in' }, ['Sign in'])]),
  ]);
}
