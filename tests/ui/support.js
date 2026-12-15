// What every test of the browser suite shares: Users made through the real
// stack, mail read from Mailpit, a Disabled User, and an Image Hidden through
// runway's Admin Console API.

import { expect } from '@playwright/test';
import { need, run } from './env.js';

/**
 * @typedef {import('@playwright/test').APIRequestContext} Request
 * @typedef {{ email: string, password: string, displayName: string }} Account
 */

const mailpit = () => need('MAILPIT_TEST_URL', 'http://127.0.0.1:8025');
const adminConsole = () => need('RUNWAY_ADMIN_TEST_URL', 'http://127.0.0.1:8081');
const siteBinary = () => need('RUNWAY_SITE_TEST_BINARY', 'target/debug/runway-site');
// A request from the setup code carries no `Sec-Fetch-Site`, and the CSRF rule
// lets one through when it carries no `Origin` either.

let counter = 0;

/** An address and password no other test uses. */
export function newAccount() {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${++counter}`;
  return {
    email: `user-${id}@example.com`,
    password: `a long enough password ${id}`,
    displayName: `Tester ${counter}`,
  };
}

/**
 * Every mail to an address, oldest first, as `{ id, text }`.
 *
 * @param {Request} request
 * @param {string} email
 */
async function mailTo(request, email) {
  const found = await request.get(`${mailpit()}/api/v1/search`, {
    params: { query: `to:"${email}"` },
  });
  const { messages } = await found.json();
  const ids = /** @type {{ ID: string }[]} */ (messages).map((message) => message.ID).reverse();
  return Promise.all(
    ids.map(async (id) => {
      const message = await (await request.get(`${mailpit()}/api/v1/message/${id}`)).json();
      return { id, text: /** @type {string} */ (message.Text) };
    }),
  );
}

/**
 * The token in the link of the `count`-th mail to an address, waiting for it.
 *
 * @param {Request} request
 * @param {string} email
 * @param {number} [count] 1 for the first mail, 2 for the second.
 */
export async function tokenFromMail(request, email, count = 1) {
  /** @type {string | undefined} */
  let token;
  await expect
    .poll(
      async () => {
        const mails = await mailTo(request, email);
        token = mails[count - 1]?.text.match(/#token=([A-Za-z0-9_-]+)/)?.[1];
        return token;
      },
      { message: `mail ${count} to ${email} with a link`, timeout: 15_000 },
    )
    .toBeTruthy();
  return /** @type {string} */ (token);
}

/**
 * Makes a User of their own: signed up, and Verified unless `verified` is false.
 *
 * @param {Request} request
 * @param {{ verified?: boolean, disabled?: boolean }} [options]
 * @returns {Promise<Account>}
 */
export async function newUser(request, { verified = true, disabled = false } = {}) {
  const account = newAccount();
  const signUp = await request.post('/api/sign-up', {
    data: { email: account.email, display_name: account.displayName, password: account.password },
  });
  expect(signUp.status()).toBe(202);
  if (verified) {
    const token = await tokenFromMail(request, account.email);
    const verify = await request.post('/api/verify-email', { data: { token } });
    expect(verify.status()).toBe(200);
  }
  if (disabled) await disableUser(account.email);
  return account;
}

/** Disables a User, as the Operator does on the host. @param {string} email */
export async function disableUser(email) {
  await run(siteBinary(), ['disable-user', email]);
}

/**
 * Signs in to runway's Admin Console API as the dev Admin.
 *
 * @param {Request} request
 */
async function adminToken(request) {
  const response = await request.post(`${adminConsole()}/api/sessions`, {
    data: { login: 'dev', password: need('RUNWAY_ADMIN_TEST_PASSWORD', 'runway-dev-password') },
  });
  expect(response.status()).toBe(200);
  return /** @type {string} */ ((await response.json()).token);
}

/**
 * Hides an Image, or shows it again, through runway's Admin Console API.
 *
 * @param {Request} request
 * @param {number} imageId
 * @param {boolean} hidden
 */
export async function setImageHidden(request, imageId, hidden) {
  const token = await adminToken(request);
  const response = await request.post(
    `${adminConsole()}/api/images/${imageId}/${hidden ? 'hide' : 'unhide'}`,
    { headers: { authorization: `Bearer ${token}` }, data: {} },
  );
  expect(response.status(), await response.text()).toBeLessThan(300);
}

/**
 * Signs a User in through the browser's own form.
 *
 * @param {import('@playwright/test').Page} page
 * @param {Account} account
 */
export async function signInThroughForm(page, account) {
  await page.getByLabel('Email address').fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

/**
 * Signs in through the page and waits for the dock.
 *
 * @param {import('@playwright/test').Page} page
 * @param {Account} account
 * @param {string} [next]
 */
export async function signedIn(page, account, next = '/') {
  await page.goto(next === '/' ? '/sign-in' : `/sign-in?next=${encodeURIComponent(next)}`);
  await signInThroughForm(page, account);
  await expect(page.getByRole('navigation', { name: 'Places' })).toBeVisible();
}

/**
 * The link to a page of the site in a mail to an address, waiting for it: the
 * whole address, with its `#token=…`, as a User would open it.
 *
 * @param {Request} request
 * @param {string} email
 * @param {'/verify-email' | '/reset-password' | '/confirm-email'} path
 */
export async function linkFromMail(request, email, path) {
  /** @type {string | undefined} */
  let link;
  const pattern = new RegExp(`https?://\\S+?${path}#token=[A-Za-z0-9_-]+`);
  await expect
    .poll(
      async () => {
        for (const mail of await mailTo(request, email)) link = mail.text.match(pattern)?.[0];
        return link;
      },
      { message: `a mail to ${email} with a link to ${path}`, timeout: 15_000 },
    )
    .toBeTruthy();
  return /** @type {string} */ (link);
}
