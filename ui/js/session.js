// Who is signed in. The cookie is HttpOnly, so the only way to know is to ask.

import { ApiError, api, isRecord } from './api.js';

/**
 * @typedef {object} User
 * @property {string} email
 * @property {string} display_name
 */

/**
 * Checks that what the API sent is a User, so nothing else is kept as one.
 *
 * @param {unknown} data
 * @returns {User}
 * @throws {ApiError} When it is not.
 */
function asUser(data) {
  if (isRecord(data) && typeof data.email === 'string' && typeof data.display_name === 'string') {
    return { email: data.email, display_name: data.display_name };
  }
  throw new ApiError({
    status: 200,
    code: 'internal',
    message: 'the site answered with something that is not a User',
  });
}

/** @type {User | null} */
let user = null;

/** The signed-in User, as the last call to the API found them. */
export const currentUser = () => user;

/**
 * Sets the signed-in User, or `null` for nobody.
 *
 * @param {User | null} next
 */
export function setUser(next) {
  user = next;
}

/**
 * Asks the API who is signed in, and remembers the answer. A 401 means nobody.
 *
 * @returns {Promise<User | null>}
 * @throws {ApiError} When the site does not answer, or fails.
 */
export async function refreshSession() {
  try {
    user = asUser(await api('GET', '/me', { handleUnauthorized: false }));
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) user = null;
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
 * @throws {ApiError}
 */
export async function signIn(email, password) {
  const signedIn = asUser(await api('POST', '/sign-in', { body: { email, password } }));
  user = signedIn;
  return signedIn;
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

/**
 * Remembers the User the API answered with after a change to the account.
 *
 * @param {unknown} data The API's body.
 * @returns {User}
 * @throws {ApiError} When it is not a User.
 */
export function rememberUser(data) {
  user = asUser(data);
  return user;
}
