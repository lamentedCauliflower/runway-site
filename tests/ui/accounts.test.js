import { expect, test } from '@playwright/test';
import { newAccount, newUser, signInThroughForm, tokenFromMail, linkFromMail } from './support.js';

const dock = (/** @type {import('@playwright/test').Page} */ page) =>
  page.getByRole('navigation', { name: 'Places' });

/**
 * Fills the sign-up form.
 *
 * @param {import('@playwright/test').Page} page
 * @param {import('./support.js').Account} account
 */
async function signUpThroughForm(page, account) {
  await page.getByLabel('Email address').fill(account.email);
  await page.getByLabel('Your name').fill(account.displayName);
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: 'Sign up' }).click();
}

test.describe('sign-up and verifying the address', () => {
  test('sign up, follow the mail’s link, sign in', async ({ page, request }) => {
    const account = newAccount();
    await page.goto('/sign-up');
    await expect(page.getByRole('heading', { name: 'Make an account' })).toBeVisible();
    await page.screenshot({ path: 'test-results/sign-up-desktop.png' });

    await signUpThroughForm(page, account);
    await expect(page.getByRole('heading', { name: 'Check your mail' })).toBeFocused();
    await expect(page.getByText(`A mail is on its way to ${account.email}.`)).toBeVisible();

    // The link in the mail is opened as a User would open it.
    const link = await linkFromMail(request, account.email, '/verify-email');
    await page.goto(link);
    await expect(page.getByRole('heading', { name: 'Verified' })).toBeVisible();
    await expect(page.getByText('You can sign in now')).toBeVisible();
    // The token leaves the address bar.
    await expect(page).toHaveURL((url) => url.pathname === '/verify-email' && url.hash === '');
    await page.screenshot({ path: 'test-results/verify-desktop.png' });

    await page.getByRole('link', { name: 'Sign in' }).click();
    await signInThroughForm(page, account);
    await expect(dock(page).getByRole('link', { name: account.displayName })).toBeVisible();
  });

  test('the token is never sent in a URL', async ({ page, request }) => {
    const account = await newUser(request, { verified: false });
    const token = await tokenFromMail(request, account.email);
    const urls = /** @type {string[]} */ ([]);
    page.on('request', (sent) => urls.push(sent.url()));
    await page.goto(`/verify-email#token=${token}`);
    await expect(page.getByRole('heading', { name: 'Verified' })).toBeVisible();
    expect(urls.filter((url) => url.includes(token))).toEqual([]);
  });

  test('sign-up says the same for an address that has an account', async ({ page, request }) => {
    const user = await newUser(request);
    const fresh = newAccount();

    await page.goto('/sign-up');
    await signUpThroughForm(page, fresh);
    const said = await page.getByRole('heading', { name: 'Check your mail' }).textContent();
    const body = (await page.locator('.low').textContent())?.replace(fresh.email, 'ADDRESS');

    await page.goto('/sign-up');
    await signUpThroughForm(page, { ...user, displayName: 'Someone' });
    await expect(page.getByRole('heading', { name: 'Check your mail' })).toHaveText(said ?? '');
    const again = (await page.locator('.low').textContent())?.replace(user.email, 'ADDRESS');
    expect(again).toBe(body);
  });

  test('a used link says so and offers the mail again', async ({ page, request }) => {
    const user = await newUser(request, { verified: false });
    const link = await linkFromMail(request, user.email, '/verify-email');
    await page.goto(link);
    await expect(page.getByRole('heading', { name: 'Verified' })).toBeVisible();

    await page.goto(link);
    await expect(page.getByRole('heading', { name: 'Link not valid' })).toBeVisible();
    await expect(
      page.getByText('it’s unknown, used already, or more than 24 hours old'),
    ).toBeVisible();

    await page.getByLabel('Send the verification link again to').fill(user.email);
    await page.getByRole('button', { name: 'Send it' }).click();
    await expect(
      page.getByText(`If ${user.email} has an account waiting to be verified`),
    ).toBeVisible();
  });

  test('a link that never was valid says so', async ({ page }) => {
    await page.goto('/verify-email#token=not-a-token-at-all');
    await expect(page.getByRole('heading', { name: 'Link not valid' })).toBeVisible();
    await page.screenshot({ path: 'test-results/verify-bad-desktop.png' });
  });

  test('without a token, the page asks for the link from the mail', async ({ page }) => {
    await page.goto('/verify-email');
    await expect(page.getByRole('heading', { name: 'No link' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send it' })).toBeVisible();
  });

  test('a too-short password says why, with the guidance beside the field', async ({ page }) => {
    const account = { ...newAccount(), password: 'too short' };
    await page.goto('/sign-up');
    const guide = page.locator('.guide').last();
    await expect(guide).toContainText('at least 15 characters');
    await expect(page.getByLabel('Password', { exact: true })).toHaveAccessibleDescription(
      /at least 15 characters/,
    );

    await signUpThroughForm(page, account);
    await expect(page.getByRole('alert')).toContainText('That password is too short');
    await expect(page.getByLabel('Password', { exact: true })).toBeFocused();
    await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expect(guide).toContainText('a password manager can make and remember one for you');
    await expect(page).toHaveURL(/\/sign-up$/);
    await page.screenshot({ path: 'test-results/sign-up-short-desktop.png' });
  });

  test('a too-common password says why', async ({ page }) => {
    const account = { ...newAccount(), password: 'passwordpassword' };
    await page.goto('/sign-up');
    await signUpThroughForm(page, account);
    await expect(page.getByRole('alert')).toContainText('too common');
  });

  test('a password that is the email address says why', async ({ page }) => {
    const account = newAccount();
    await page.goto('/sign-up');
    await signUpThroughForm(page, { ...account, password: account.email });
    await expect(page.getByRole('alert')).toContainText(
      'A password can’t be your email address, or the part before the @.',
    );
  });

  test('Show and Hide work by keyboard', async ({ page }) => {
    await page.goto('/sign-up');
    const password = page.getByLabel('Password', { exact: true });
    await password.focus();
    await page.keyboard.type('a secret');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Show' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(password).toHaveAttribute('type', 'text');
    await expect(password).toHaveValue('a secret');
    await expect(page.getByRole('button', { name: 'Hide' })).toBeFocused();
    await page.keyboard.press('Space');
    await expect(password).toHaveAttribute('type', 'password');
  });

  test('the fields work with password managers and autofill', async ({ page }) => {
    await page.goto('/sign-up');
    await expect(page.getByLabel('Email address')).toHaveAttribute('autocomplete', 'email');
    await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute(
      'autocomplete',
      'new-password',
    );
    await expect(page.getByLabel('Password', { exact: true })).not.toHaveAttribute('readonly');
    // Paste is not blocked: a pasted value is the value.
    await page.getByLabel('Password', { exact: true }).fill('pasted in whole by a manager');
    await expect(page.getByLabel('Password', { exact: true })).toHaveValue(
      'pasted in whole by a manager',
    );
  });

  test('too many sign-ups for one address says how long to wait', async ({ page }) => {
    const account = newAccount();
    await page.goto('/sign-up');
    for (let attempt = 0; attempt < 6; attempt++) {
      await page.getByLabel('Email address').fill(account.email);
      await page.getByLabel('Your name').fill(account.displayName);
      await page.getByLabel('Password', { exact: true }).fill(account.password);
      await page.getByRole('button', { name: 'Sign up' }).click();
      // The form is accepted until the limit; each acceptance replaces the page.
      const answer = page
        .getByRole('heading', { name: 'Check your mail' })
        .or(page.getByRole('alert').filter({ hasText: /Wait \d+/ }));
      await expect(answer).toBeVisible();
      if (await page.getByRole('alert').count()) break;
      await page.goto('/sign-up');
    }
    await expect(page.getByRole('alert')).toContainText(/Wait \d+ (seconds?|minutes?)/);
  });

  test('at 360 px sign-up fits', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto('/sign-up');
    await expect(page.getByRole('heading', { name: 'Make an account' })).toBeVisible();
    const fits = await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    );
    expect(fits).toBe(true);
    await page.screenshot({ path: 'test-results/sign-up-360.png' });
  });
});

test.describe('resetting a forgotten password', () => {
  test('ask, follow the link, set a new password, sign in with it', async ({ page, request }) => {
    const user = await newUser(request);
    const fresh = 'a brand new long password 20261214';

    await page.goto('/sign-in');
    await page.getByRole('link', { name: 'Forgot the password?' }).click();
    await expect(page.getByRole('heading', { name: 'Forgotten password' })).toBeVisible();
    await page.screenshot({ path: 'test-results/reset-ask-desktop.png' });
    await page.getByLabel('Your account’s email address').fill(user.email);
    await page.getByRole('button', { name: 'Send me a link' }).click();
    await expect(
      page.getByText(`If ${user.email} has an account, a mail with a link is on its way`),
    ).toBeVisible();

    // The reset mail is the second mail to the address, after the verification.
    const link = await linkFromMail(request, user.email, '/reset-password');
    await page.goto(link);
    await expect(page.getByRole('heading', { name: 'New password' })).toBeVisible();
    await page.screenshot({ path: 'test-results/reset-new-desktop.png' });
    await page.getByLabel('New password').fill(fresh);
    await page.getByRole('button', { name: 'Set the password' }).click();
    await expect(page.getByRole('heading', { name: 'Password set' })).toBeFocused();
    await expect(page).toHaveURL((url) => url.pathname === '/reset-password' && url.hash === '');
    await page.screenshot({ path: 'test-results/reset-done-desktop.png' });

    await page.getByRole('link', { name: 'Sign in' }).click();
    await signInThroughForm(page, { ...user, password: user.password });
    await expect(page.getByText('Wrong email or password.')).toBeVisible();
    await signInThroughForm(page, { ...user, password: fresh });
    await expect(dock(page)).toBeVisible();
  });

  test('the request says the same for an address with no account', async ({ page, request }) => {
    const user = await newUser(request);
    const nobody = newAccount();
    const say = async (/** @type {string} */ address) => {
      await page.goto('/reset-password');
      await page.getByLabel('Your account’s email address').fill(address);
      await page.getByRole('button', { name: 'Send me a link' }).click();
      const text = await page.getByRole('alert').textContent();
      return text?.replace(address, 'ADDRESS');
    };
    expect(await say(nobody.email)).toBe(await say(user.email));
  });

  test('a used link says so and offers a new one', async ({ page, request }) => {
    const user = await newUser(request);
    await request.post('/api/password-reset', { data: { email: user.email } });
    const link = await linkFromMail(request, user.email, '/reset-password');

    await page.goto(link);
    await page.getByLabel('New password').fill('a first new long password 1');
    await page.getByRole('button', { name: 'Set the password' }).click();
    await expect(page.getByRole('heading', { name: 'Password set' })).toBeVisible();

    await page.goto(link);
    await page.getByLabel('New password').fill('a second new long password 2');
    await page.getByRole('button', { name: 'Set the password' }).click();
    await expect(page.getByRole('heading', { name: 'Link not valid' })).toBeVisible();
    await page.getByRole('link', { name: 'Ask for a new one' }).click();
    await expect(page.getByRole('heading', { name: 'Forgotten password' })).toBeVisible();
  });

  test('a refused new password says why and keeps the link', async ({ page, request }) => {
    const user = await newUser(request);
    await request.post('/api/password-reset', { data: { email: user.email } });
    const link = await linkFromMail(request, user.email, '/reset-password');

    await page.goto(link);
    await page.getByLabel('New password').fill('short');
    await page.getByRole('button', { name: 'Set the password' }).click();
    await expect(page.getByRole('alert')).toContainText('That password is too short');
    await expect(page.getByLabel('New password')).toBeFocused();

    await page.getByLabel('New password').fill('now a long enough password 3');
    await page.getByRole('button', { name: 'Set the password' }).click();
    await expect(page.getByRole('heading', { name: 'Password set' })).toBeVisible();
  });

  test('too many requests for one address says how long to wait', async ({ page }) => {
    const account = newAccount();
    await page.goto('/reset-password');
    for (let attempt = 0; attempt < 6; attempt++) {
      await page.getByLabel('Your account’s email address').fill(account.email);
      await page.getByRole('button', { name: 'Send me a link' }).click();
    }
    await expect(page.getByRole('alert')).toContainText(/Wait \d+ (seconds?|minutes?)/);
  });

  test('too many resends for one address says how long to wait', async ({ page }) => {
    const account = newAccount();
    await page.goto('/verify-email');
    for (let attempt = 0; attempt < 6; attempt++) {
      await page.getByLabel('Send the verification link again to').fill(account.email);
      await page.getByRole('button', { name: 'Send it' }).click();
    }
    await expect(page.getByRole('alert')).toContainText(/Wait \d+ (seconds?|minutes?)/);
  });
});
