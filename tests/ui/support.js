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

/**
 * Every page a signed-in User reaches, by address, with the address the dock
 * marks as the current place (if any). Makes a Board of their own with an Image
 * Saved to it, and Likes the Image, so every list has something in it.
 * `images` says whether the page shows Images with alt text of their own (the
 * Designers index's rows, a Designer's Collection rows and My Boards' covers
 * are decorative). `ready` selects what the page draws once its list has
 * loaded, for `drawn`.
 *
 * The addresses that differ only by their `#token` are never next to each
 * other, so a `goto` is always a new page.
 *
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<{ name: string, path: string, here: string | null, images: boolean, ready?: string }[]>}
 */
export async function pagesOfTheSite(page) {
  const feed = await (
    await page.request.get('/api/images', { params: { order: 'newest' } })
  ).json();
  const image = feed.items[0];
  const board = await (
    await page.request.post('/api/boards', { data: { name: 'Tailoring' } })
  ).json();
  expect((await page.request.put(`/api/boards/${board.id}/saves/${image.id}`)).status()).toBe(204);
  expect((await page.request.put(`/api/images/${image.id}/like`)).status()).toBeLessThan(300);
  return [
    { name: 'the Feed', path: '/', here: '/', images: true, ready: '.shot img' },
    {
      name: 'the Feed, newest first',
      path: '/?order=newest',
      here: '/',
      images: true,
      ready: '.shot img',
    },
    {
      name: 'the Designers',
      path: '/designers',
      here: '/designers',
      images: false,
      ready: '.rows .row',
    },
    {
      name: 'a Designer',
      path: `/designers/${image.collection.designer.id}`,
      here: '/designers',
      images: true,
      ready: '.collections .row',
    },
    {
      name: 'a Collection',
      path: `/collections/${image.collection.id}`,
      here: null,
      images: true,
      ready: '.shot img',
    },
    {
      name: 'an Image',
      path: `/images/${image.id}`,
      here: null,
      images: true,
      ready: '.frame img',
    },
    { name: 'my Likes', path: '/likes', here: '/likes', images: true, ready: '.shot img' },
    { name: 'my Boards', path: '/boards', here: '/boards', images: false, ready: '.tile' },
    {
      name: 'a Board',
      path: `/boards/${board.id}`,
      here: '/boards',
      images: true,
      ready: '.shot img',
    },
    {
      name: 'a link to confirm an address that is not valid',
      path: '/confirm-email#token=nonsense',
      here: null,
      images: false,
    },
    { name: 'my account', path: '/account', here: '/account', images: false },
    {
      name: 'the confirm-an-address page with no link',
      path: '/confirm-email',
      here: null,
      images: false,
    },
    { name: 'a page that is not there', path: '/nowhere', here: null, images: false },
  ];
}

/**
 * Waits until a page of `pagesOfTheSite` is drawn: its h1, the first items of
 * its list (`ready`) and no loading timer left. A walk that inspects a page
 * calls this first, so it never inspects the shell of a list.
 *
 * @param {import('@playwright/test').Page} page
 * @param {{ ready?: string }} entry
 */
export async function drawn(page, { ready }) {
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  if (ready) await expect(page.locator(ready).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.timer')).toHaveCount(0, { timeout: 30_000 });
}

/**
 * The pages a visitor who is not signed in reaches: the account pages, each in
 * every state. No two neighbours differ by their `#token` alone.
 */
export const visitorPages = [
  { name: 'ask for a new password', path: '/reset-password' },
  { name: 'verify an address, with no link', path: '/verify-email' },
  { name: 'sign up', path: '/sign-up' },
  { name: 'set a new password', path: '/reset-password#token=nonsense' },
  { name: 'sign in', path: '/sign-in' },
  { name: 'verify an address, a link that is not valid', path: '/verify-email#token=nonsense' },
];
