import { api } from '../api.js';
import { h } from '../dom.js';
import { field, message, onSubmit, passwordField } from '../forms.js';
import { hideDock, showDock } from '../frame.js';
import { confirmPanel } from '../panel.js';
import { navigate } from '../router.js';
import { currentUser, rememberUser, setUser } from '../session.js';
import { setNotice } from './sign-in.js';

/**
 * Marks a field as refused and puts the focus back on it; typing clears it.
 *
 * @param {HTMLInputElement} input
 */
function refuseField(input) {
  input.setAttribute('aria-invalid', 'true');
  input.addEventListener('input', () => input.removeAttribute('aria-invalid'), { once: true });
  input.focus();
}

/**
 * The form that changes the Display name.
 *
 * @param {string} displayName
 * @param {(user: import('../session.js').User) => void} changed
 */
function nameForm(displayName, changed) {
  const name = field('The site greets you by it', {
    name: 'display_name',
    required: true,
    maxlength: '50',
    autocomplete: 'nickname',
    value: displayName,
  });
  const msg = message();
  const form = h('form', { class: 'f-name' }, [
    h('h2', {}, ['Your name']),
    h('label', { for: name.input.id }, ['The site greets you by it']),
    h('span', { class: 'row-in' }, [
      name.input,
      h('button', { class: 'btn', type: 'submit' }, ['Change it']),
    ]),
    msg.node,
  ]);
  onSubmit(
    form,
    msg,
    async () => {
      const user = rememberUser(
        await api('PATCH', '/me', { body: { display_name: name.input.value.trim() } }),
      );
      changed(user);
      msg.say('Changed.');
    },
    (refusal) => {
      if (refusal.code === 'invalid_display_name') refuseField(name.input);
    },
  );
  return form;
}

/**
 * The form that changes the password.
 *
 * @param {string} email
 */
function passwordForm(email) {
  // For a password manager: it saves the new password against this address.
  const who = h('input', {
    class: 'sr',
    tabindex: '-1',
    'aria-hidden': 'true',
    autocomplete: 'username',
    readonly: true,
    value: email,
  });
  const current = passwordField('Current password', 'current-password', {
    name: 'current_password',
  });
  const next = passwordField('New password', 'new-password', {
    name: 'new_password',
    advise: true,
  });
  const msg = message();
  const form = h('form', { class: 'f-password' }, [
    h('h2', {}, ['Password']),
    who,
    ...current.nodes,
    ...next.nodes,
    h('p', { class: 'acts' }, [
      h('button', { class: 'btn', type: 'submit' }, ['Change the password']),
    ]),
    msg.node,
  ]);
  onSubmit(
    form,
    msg,
    async () => {
      await api('PUT', '/me/password', {
        body: { current_password: current.input.value, new_password: next.input.value },
      });
      form.reset();
      msg.say('Changed. Your other sessions have ended; this one stays.');
    },
    (refusal) => {
      if (refusal.code === 'wrong_password') current.refuse(refusal);
      else if (refusal.code.startsWith('password_')) next.refuse(refusal);
    },
  );
  return form;
}

/**
 * The form that asks for a new email address.
 *
 * @param {string} email The address the account has.
 */
function emailForm(email) {
  const address = field('A new address', {
    type: 'email',
    name: 'email',
    required: true,
    autocomplete: 'email',
  });
  const msg = message();
  const form = h('form', { class: 'f-email' }, [
    h('h2', {}, ['Email address']),
    h('label', { for: address.input.id }, ['A new address']),
    h('span', { class: 'row-in' }, [
      address.input,
      h('button', { class: 'btn', type: 'submit' }, ['Send a link to it']),
    ]),
    msg.node,
  ]);
  onSubmit(
    form,
    msg,
    async () => {
      const wanted = address.input.value.trim();
      await api('POST', '/me/email', { body: { email: wanted } });
      form.reset();
      msg.say(
        `A link is on its way to ${wanted}. Nothing changes until you follow it, within 24 hours; ${email} is told too.`,
      );
    },
    (refusal) => {
      if (refusal.code === 'invalid_email' || refusal.code === 'email_taken')
        refuseField(address.input);
    },
  );
  return form;
}

/** The form that deletes the account, after a confirmation. */
function deleteForm() {
  const password = passwordField('Your password', 'current-password');
  const msg = message();
  const form = h('form', { class: 'f-delete' }, [
    h('h2', {}, ['Delete the account']),
    h('p', {}, ['Your Likes and Boards go at once and for good, and you are signed out.']),
    ...password.nodes,
    h('p', { class: 'acts' }, [
      h('button', { class: 'btn', type: 'submit' }, ['Delete my account']),
    ]),
    msg.node,
  ]);
  onSubmit(
    form,
    msg,
    async () => {
      const sure = await confirmPanel({
        title: 'Delete your account?',
        text: 'Your Likes and Boards go at once and for good. This can’t be undone.',
        yes: 'Delete it',
        no: 'Keep it',
      });
      if (!sure) return;
      await api('DELETE', '/me', { body: { password: password.input.value } });
      setUser(null);
      hideDock();
      setNotice('Your account is deleted, with its Likes and Boards.');
      navigate('/sign-in');
    },
    (refusal) => {
      if (refusal.code === 'wrong_password') password.refuse(refusal);
    },
  );
  return form;
}

/**
 * `/account`: the Display name, the password, the email address, and deleting it.
 *
 * @returns {import('../router.js').Page}
 */
export function accountPage() {
  // The router has just asked who is signed in, so the User is known here.
  const user = currentUser();
  if (!user) throw new Error('the account page needs a signed-in User');

  const name = h('span', { class: 'yours-type name' }, [user.display_name]);
  const email = h('span', { class: 'email' }, [user.email]);
  const forms = h('div', { class: 'forms' }, [
    nameForm(user.display_name, (changed) => {
      name.textContent = changed.display_name;
      showDock(changed.display_name);
    }),
    passwordForm(user.email),
    emailForm(user.email),
    deleteForm(),
  ]);
  return {
    title: 'Your account',
    node: h('div', { class: 'page account' }, [
      h('header', { class: 'head' }, [
        h('h1', { class: 'huge', tabindex: '-1' }, [name]),
        h('p', { class: 'sub' }, ['Signed in as ', email, '. Only you see the name above.']),
      ]),
      forms,
    ]),
  };
}
