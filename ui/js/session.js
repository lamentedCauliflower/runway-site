// Who is signed in. The cookie is HttpOnly, so the only way to know is to ask.

import { api } from './api.js';

/**
 * @typedef {object} User
 * @property {string} email
 * @property {string} display_name
 */

/** @type {User | null} */
let user = null;

/** The signed-in User, as the last call to the API found them. */
export const currentUser = () => user;

/** @param {User | null} next */
export function setUser(next) {
  user = next;
}

/**
 * Asks the API who is signed in, and remembers the answer. A 401 means nobody.
 *
 * @returns {Promise<User | null>}
 * @throws {import('./api.js').ApiError} When the site does not answer, or fails.
 */
export async function refreshSession() {
  try {
    user = await api('GET', '/me', { handleUnauthorized: false });
  } catch (error) {
    if (error instanceof Error && 'status' in error && error.status === 401) user = null;
    else throw error;
  }
  return user;
}

/**
 * Signs in. Throws what the API refuses with.
 *
 * @param {string} email
 * @param {string} password
 * @returns {Promise<User>}
 */
export async function signIn(email, password) {
  user = await api('POST', '/sign-in', { body: { email, password } });
  return /** @type {User} */ (user);
}

/** Ends the session. The User is signed out here whether or not the call worked. */
export async function signOut() {
  try {
    await api('POST', '/sign-out', { handleUnauthorized: false });
  } catch {
    // Signed out on this side either way: the cookie is gone or the site is.
  }
  user = null;
}
