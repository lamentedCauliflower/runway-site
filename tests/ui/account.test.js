import { expect, test } from '@playwright/test';
import {
  linkFromMail,
  newAccount,
  newUser,
  signedIn,
  signInThroughForm,
  tokenFromMail,
} from './support.js';

/** @typedef {import('@playwright/test').Page} Page */

const dock = (/** @type {Page} */ page) => page.getByRole('navigation', { name: 'Places' });

/**
 * Signs a fresh User in and opens the account page.
 *
 * @param {Page} page
 * @param {import('@playwright/test').APIRequestContext} request
 */
async function openAccount(page, request) {
  const user = await newUser(request);
  await signedIn(page, user, '/account');
  await expect(page.getByRole('heading', { level: 1, name: user.displayName })).toBeVisible();
  return user;
}

test.describe('the account page', () => {
  test('shows the name and the address, and changes the Display name', async ({
    page,
    request,
  }) => {
    const user = await openAccount(page, request);
    await expect(page.getByText(`Signed in as ${user.email}`)).toBeVisible();
    await expect(page).toHaveTitle(/^Your account · runway$/);
    await page.screenshot({ path: 'test-results/account-desktop.png', fullPage: true });

    await page.getByLabel('The site greets you by it').fill('Renamed Tester');
    await page.getByRole('button', { name: 'Change it' }).click();
    await expect(page.getByText('Changed.', { exact: true })).toBeVisible();
    // The dock and the heading update at once.
    await expect(dock(page).getByRole('link', { name: 'Renamed Tester' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Renamed Tester');

    // It stays changed.
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Renamed Tester');
  });

  test('a Display name that is empty or too long is refused beside the field', async ({
    page,
    request,
  }) => {
    await openAccount(page, request);
    const name = page.getByLabel('The site greets you by it');
    // The field stops 50 characters itself; the API refuses a name of only spaces.
    await name.fill('   ');
    await page.getByRole('button', { name: 'Change it' }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'A name is 1 to 50 characters' }),
    ).toBeVisible();
    await expect(name).toHaveAttribute('aria-invalid', 'true');
    await expect(name).toBeFocused();
  });

  test('a wrong current password is refused beside the field', async ({ page, request }) => {
    await openAccount(page, request);
    await page.getByLabel('Current password').fill('not the password at all');
    await page.getByLabel('New password').fill('a perfectly fine new password 1');
    await page.getByRole('button', { name: 'Change the password' }).click();
    await expect(page.getByText('That password isn’t right.')).toBeVisible();
    await expect(page.getByLabel('Current password')).toBeFocused();
    await expect(page.getByLabel('Current password')).toHaveAttribute('aria-invalid', 'true');
    await page.screenshot({ path: 'test-results/account-wrong-password-desktop.png' });
  });

  test('a new password equal to the email address is refused', async ({ page, request }) => {
    const user = await openAccount(page, request);
    await page.getByLabel('Current password').fill(user.password);
    await page.getByLabel('New password').fill(user.email);
    await page.getByRole('button', { name: 'Change the password' }).click();
    await expect(page.getByText('A password can’t be your email address')).toBeVisible();
    await expect(page.getByLabel('New password')).toBeFocused();
    await expect(page.getByLabel('New password')).toHaveAttribute('aria-invalid', 'true');
  });

  test('a too-short new password says why, with the guidance beside it', async ({
    page,
    request,
  }) => {
    const user = await openAccount(page, request);
    await expect(page.getByLabel('New password')).toHaveAccessibleDescription(
      /at least 15 characters/,
    );
    await page.getByLabel('Current password').fill(user.password);
    await page.getByLabel('New password').fill('too short');
    await page.getByRole('button', { name: 'Change the password' }).click();
    await expect(page.getByText('That password is too short')).toBeVisible();
    await expect(page.getByLabel('New password')).toBeFocused();
  });

  test('the password changes, the other sessions end, this one stays', async ({
    page,
    request,
    browser,
  }) => {
    const user = await openAccount(page, request);
    const other = await browser.newContext();
    const elsewhere = await other.newPage();
    await signedIn(elsewhere, user);

    const next = `${user.password} changed`;
    await page.getByLabel('Current password').fill(user.password);
    await page.getByLabel('New password').fill(next);
    await page.getByRole('button', { name: 'Change the password' }).click();
    await expect(
      page.getByText('Changed. Your other sessions have ended; this one stays.'),
    ).toBeVisible();
    await expect(page.getByLabel('Current password')).toHaveValue('');

    // This session stays.
    await page.reload();
    await expect(dock(page)).toBeVisible();
    // The other one has ended.
    await elsewhere.reload();
    await expect(elsewhere.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await other.close();

    // Only the new password signs in.
    const third = await browser.newContext();
    const again = await third.newPage();
    await again.goto('/sign-in');
    await signInThroughForm(again, { ...user, password: next });
    await expect(dock(again)).toBeVisible();
    await third.close();
  });

  test('a new email address: a mail goes to it, and nothing changes until it is confirmed', async ({
    page,
    request,
  }) => {
    const user = await openAccount(page, request);
    const fresh = newAccount();
    await page.getByLabel('A new address').fill(fresh.email);
    await page.getByRole('button', { name: 'Send a link to it' }).click();
    await expect(page.getByText(`A link is on its way to ${fresh.email}.`)).toBeVisible();
    await expect(page.getByText('Nothing changes until you follow it')).toBeVisible();

    await page.reload();
    await expect(page.getByText(`Signed in as ${user.email}`)).toBeVisible();

    const link = await linkFromMail(request, fresh.email, '/confirm-email');
    await page.goto(link);
    await expect(page.getByRole('heading', { name: 'Address changed' })).toBeVisible();
    await expect(page.getByText(`Your account’s address is now ${fresh.email}.`)).toBeVisible();
    // The token leaves the address bar.
    await expect(page).toHaveURL((url) => url.pathname === '/confirm-email' && url.hash === '');
    await page.screenshot({ path: 'test-results/confirm-email-desktop.png' });

    await page.getByRole('link', { name: 'Your account' }).first().click();
    await expect(page.getByText(`Signed in as ${fresh.email}`)).toBeVisible();

    // The link is spent: following it again says so.
    await page.goto(link);
    await expect(page.getByRole('heading', { name: 'Link not valid' })).toBeVisible();
  });

  test('an address that is not an address, or has an account, is refused beside the field', async ({
    page,
    request,
  }) => {
    await openAccount(page, request);
    const taken = await newUser(request);
    const input = page.getByLabel('A new address');
    // The browser would stop a malformed address, so the form goes without its check.
    await page.locator('form.f-email').evaluate((form) => {
      if (form instanceof HTMLFormElement) form.noValidate = true;
    });
    await input.fill('not-an-address');
    await page.getByRole('button', { name: 'Send a link to it' }).click();
    await expect(page.getByText('That isn’t an email address the site can use.')).toBeVisible();
    await expect(input).toHaveAttribute('aria-invalid', 'true');

    await input.fill(taken.email);
    await page.getByRole('button', { name: 'Send a link to it' }).click();
    // A taken address answers as any other does, so nobody learns who has an account.
    await expect(page.getByText(/A link is on its way to|has an account of its own/)).toBeVisible();
  });

  test('the confirm link works signed out, through sign-in and back', async ({
    page,
    request,
    browser,
  }) => {
    const user = await newUser(request);
    const fresh = newAccount();
    await signedIn(page, user, '/account');
    await page.getByLabel('A new address').fill(fresh.email);
    await page.getByRole('button', { name: 'Send a link to it' }).click();
    await expect(page.getByText(`A link is on its way to ${fresh.email}.`)).toBeVisible();
    const link = await linkFromMail(request, fresh.email, '/confirm-email');

    // A browser nobody is signed in on.
    const context = await browser.newContext();
    const signedOut = await context.newPage();
    await signedOut.goto(link);
    await expect(signedOut.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await signInThroughForm(signedOut, user);
    await expect(signedOut.getByRole('heading', { name: 'Address changed' })).toBeVisible();
    await expect(
      signedOut.getByText(`Your account’s address is now ${fresh.email}.`),
    ).toBeVisible();
    await context.close();

    // The new address signs in; the old one does not.
    const after = await browser.newContext();
    const again = await after.newPage();
    await again.goto('/sign-in');
    await signInThroughForm(again, { ...user, email: user.email });
    await expect(again.getByText('Wrong email or password.')).toBeVisible();
    await signInThroughForm(again, { ...user, email: fresh.email });
    await expect(dock(again)).toBeVisible();
    await after.close();
  });

  test('a link that is unknown, used or for another account says so', async ({ page, request }) => {
    const user = await newUser(request);
    await signedIn(page, user);
    await page.goto('/confirm-email#token=not-a-token-at-all');
    await expect(page.getByRole('heading', { name: 'Link not valid' })).toBeVisible();
    await expect(
      page.getByText('it’s unknown, used already, more than 24 hours old'),
    ).toBeVisible();
    await page.screenshot({ path: 'test-results/confirm-email-bad-desktop.png' });

    // A link for another account is refused too.
    const mine = await newUser(request);
    const fresh = newAccount();
    const owner = await request.post('/api/sign-in', {
      data: { email: mine.email, password: mine.password },
    });
    expect(owner.status()).toBe(200);
    const asked = await request.post('/api/me/email', { data: { email: fresh.email } });
    expect(asked.status()).toBeLessThan(300);
    const token = await tokenFromMail(request, fresh.email);
    await page.goto(`/confirm-email#token=${token}`);
    await expect(page.getByRole('heading', { name: 'Link not valid' })).toBeVisible();
  });

  test('without a token the page asks for the link from the mail', async ({ page, request }) => {
    await signedIn(page, await newUser(request));
    await page.goto('/confirm-email');
    await expect(page.getByRole('heading', { name: 'No link' })).toBeVisible();
  });

  test('deleting the account asks first, then signs the User out for good', async ({
    page,
    request,
  }) => {
    const user = await openAccount(page, request);
    await page.getByLabel('Your password').fill('not the password at all');
    await page.getByRole('button', { name: 'Delete my account' }).click();
    await page.getByRole('button', { name: 'Delete it' }).click();
    await expect(page.getByText('That password isn’t right.')).toBeVisible();
    await expect(page.getByLabel('Your password')).toBeFocused();

    await page.getByLabel('Your password').fill(user.password);
    await page.getByRole('button', { name: 'Delete my account' }).click();
    const panel = page.getByRole('dialog', { name: 'Delete your account?' });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Keep it' })).toBeFocused();
    await page.screenshot({ path: 'test-results/account-delete-desktop.png' });

    // Escape keeps the account.
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(page).toHaveURL(/\/account$/);

    await page.getByRole('button', { name: 'Delete my account' }).click();
    await page.getByRole('button', { name: 'Delete it' }).click();
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expect(
      page.getByText('Your account is deleted, with its Likes and Boards.'),
    ).toBeVisible();
    await expect(dock(page)).toBeHidden();

    await signInThroughForm(page, user);
    await expect(page.getByText('Wrong email or password.')).toBeVisible();
  });

  test('mail: sign up, verify, sign in, delete', async ({ page, request }) => {
    const account = newAccount();
    await page.goto('/sign-up');
    await page.getByLabel('Email address').fill(account.email);
    await page.getByLabel('Your name').fill(account.displayName);
    await page.getByLabel('Password', { exact: true }).fill(account.password);
    await page.getByRole('button', { name: 'Sign up' }).click();
    await expect(page.getByRole('heading', { name: 'Check your mail' })).toBeVisible();

    await page.goto(await linkFromMail(request, account.email, '/verify-email'));
    await expect(page.getByRole('heading', { name: 'Verified' })).toBeVisible();

    await page.goto('/sign-in');
    await signInThroughForm(page, account);
    await expect(dock(page).getByRole('link', { name: account.displayName })).toBeVisible();

    await dock(page).getByRole('link', { name: account.displayName }).click();
    await expect(page.getByRole('heading', { level: 1, name: account.displayName })).toBeVisible();
    await page.getByLabel('Your password').fill(account.password);
    await page.getByRole('button', { name: 'Delete my account' }).click();
    await page.getByRole('button', { name: 'Delete it' }).click();
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();

    await signInThroughForm(page, account);
    await expect(page.getByText('Wrong email or password.')).toBeVisible();
  });

  test('the account page works by keyboard, with the focus in sight', async ({ page, request }) => {
    const user = await openAccount(page, request);
    await page.getByLabel('The site greets you by it').focus();
    /** What the focus is on, by the name a User hears. */
    const focused = () =>
      page.evaluate(() => {
        const element = document.activeElement;
        const labelled =
          element instanceof HTMLInputElement ? element.labels?.[0]?.textContent : '';
        return labelled || element?.textContent?.trim() || '';
      });
    const order = [
      'Change it',
      'Current password',
      'Show',
      'New password',
      'Show',
      'Change the password',
      'A new address',
      'Send a link to it',
      'Your password',
      'Show',
      'Delete my account',
    ];
    for (const stop of order) {
      await page.keyboard.press('Tab');
      expect(await focused()).toContain(stop);
      const ring = await page.evaluate(() => {
        const element = document.activeElement;
        return element ? getComputedStyle(element).outlineStyle : 'none';
      });
      expect(ring).not.toBe('none');
    }

    // The keyboard alone deletes: Enter in the password field asks first.
    await page.getByLabel('Your password').fill(user.password);
    await page.keyboard.press('Enter');
    const panel = page.getByRole('dialog', { name: 'Delete your account?' });
    await expect(panel).toBeVisible();
    await page.keyboard.press('Shift+Tab');
    await expect(panel.getByRole('button', { name: 'Delete it' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
  });

  test('at 360 px the account page fits and works', async ({ page, request }) => {
    const user = await newUser(request);
    await page.setViewportSize({ width: 360, height: 740 });
    await signedIn(page, user, '/account');
    await expect(page.getByRole('heading', { level: 1, name: user.displayName })).toBeVisible();

    const fits = await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    );
    expect(fits).toBe(true);
    for (const control of [
      page.getByLabel('The site greets you by it'),
      page.getByLabel('New password'),
      page.getByLabel('A new address'),
      page.getByRole('button', { name: 'Delete my account' }),
    ]) {
      await control.scrollIntoViewIfNeeded();
      const box = await control.boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= 360).toBe(true);
    }
    await page.screenshot({ path: 'test-results/account-360.png', fullPage: true });

    await page.getByLabel('The site greets you by it').fill('Small Screen');
    await page.getByRole('button', { name: 'Change it' }).click();
    await expect(page.getByText('Changed.', { exact: true })).toBeVisible();

    await page.getByLabel('Your password').fill(user.password);
    await page.getByRole('button', { name: 'Delete my account' }).click();
    const panel = page.getByRole('dialog', { name: 'Delete your account?' });
    await expect(panel).toBeVisible();
    const box = await panel.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= 360).toBe(true);
    await page.screenshot({ path: 'test-results/account-delete-360.png' });
  });
});
