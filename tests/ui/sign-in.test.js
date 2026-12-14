import { expect, test } from '@playwright/test';
import { newAccount, newUser, signedIn, signInThroughForm, tokenFromMail } from './support.js';

const dock = (/** @type {import('@playwright/test').Page} */ page) =>
  page.getByRole('navigation', { name: 'Places' });

test.describe('sign-in', () => {
  test('a wrong password and an unknown address get the same answer', async ({ page, request }) => {
    const user = await newUser(request);
    await page.goto('/sign-in');

    await signInThroughForm(page, { ...user, password: 'not the right password at all' });
    const wrong = page.getByRole('alert').filter({ hasText: /wrong email or password/i });
    await expect(wrong).toBeVisible();
    const said = await wrong.textContent();

    await signInThroughForm(page, { ...newAccount() });
    await expect(wrong).toHaveText(said ?? '');
    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(dock(page)).toBeHidden();
  });

  test('an address that is not verified can ask for the mail again', async ({ page, request }) => {
    const user = await newUser(request, { verified: false });
    await page.goto('/sign-in');
    await signInThroughForm(page, user);
    await expect(page.getByText(/isn’t verified yet/)).toBeVisible();

    await page.getByRole('button', { name: 'Send the verification mail again' }).click();
    await expect(page.getByText(/a new link is on its way/)).toBeVisible();

    // The resend is a second mail, and its link verifies the address.
    const token = await tokenFromMail(request, user.email, 2);
    const verify = await request.post('/api/verify-email', { data: { token } });
    expect(verify.status()).toBe(200);
    await signInThroughForm(page, user);
    await expect(dock(page)).toBeVisible();
  });

  test('a Disabled account is told so', async ({ page, request }) => {
    const user = await newUser(request, { disabled: true });
    await page.goto('/sign-in');
    await signInThroughForm(page, user);
    await expect(page.getByRole('alert')).toContainText(/Disabled/);
    await expect(dock(page)).toBeHidden();
  });

  test('too many tries says how long to wait', async ({ page }) => {
    const account = newAccount();
    await page.goto('/sign-in');
    // Five tries an address are allowed in a window; the sixth is refused.
    for (let attempt = 0; attempt < 6; attempt++) await signInThroughForm(page, account);
    await expect(page.getByRole('alert')).toContainText(/Wait \d+ (seconds?|minutes?)/);
  });

  test('a visitor is sent to sign-in and comes back to the page they asked for', async ({
    page,
    request,
  }) => {
    const user = await newUser(request);
    await page.goto('/likes?x=1#top');
    await expect(page).toHaveURL(/\/sign-in\?next=%2Flikes%3Fx%3D1%23top$/);

    await signInThroughForm(page, user);
    await expect(page).toHaveURL(/\/likes\?x=1#top$/);
    await expect(dock(page).getByRole('link', { name: user.displayName })).toBeVisible();
  });

  test('a signed-out visit to the Feed carries next too, and signing in returns to it', async ({
    page,
    request,
  }) => {
    const user = await newUser(request);
    await page.goto('/');
    await expect(page).toHaveURL(/\/sign-in\?next=%2F$/);

    await signInThroughForm(page, user);
    await expect(page).toHaveURL(/\/$/);
    await expect(dock(page).getByRole('link', { name: user.displayName })).toBeVisible();
  });

  for (const next of [
    '//evil.example',
    'https://evil.example/',
    '/\\evil.example',
    '/\t/evil.example',
    '/\n/evil.example',
  ]) {
    test(`an unsafe next (${next}) goes to the Feed`, async ({ page, request }) => {
      const user = await newUser(request);
      await page.goto(`/sign-in?next=${encodeURIComponent(next)}`);
      await signInThroughForm(page, user);
      await expect(dock(page)).toBeVisible();
      await expect(page).toHaveURL((url) => url.pathname === '/' && url.search === '');
    });
  }

  test('Show reveals the password and then offers to hide it', async ({ page }) => {
    await page.goto('/sign-in');
    const password = page.getByLabel('Password', { exact: true });
    await expect(password).toHaveAttribute('type', 'password');

    await page.getByRole('button', { name: 'Show' }).click();
    await expect(password).toHaveAttribute('type', 'text');
    await expect(page.getByRole('button', { name: 'Show' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Hide' }).click();
    await expect(password).toHaveAttribute('type', 'password');
    await expect(page.getByRole('button', { name: 'Show' })).toBeVisible();
  });

  test('a link to the API is left to the browser, not shown as not found', async ({ page }) => {
    await page.goto('/sign-in');
    await page.evaluate(() => {
      const link = document.createElement('a');
      link.href = '/api';
      link.textContent = 'the api';
      document.body.append(link);
    });
    const answered = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api',
    );
    await page.getByRole('link', { name: 'the api' }).click();
    await answered;
    await expect(page).toHaveURL(/\/api$/);
    await expect(page.getByRole('heading', { name: /not found/i })).toHaveCount(0);
  });

  test('a keyboard alone signs in', async ({ page, request }) => {
    const user = await newUser(request);
    await page.goto('/sign-in');
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();

    await page.keyboard.press('Tab');
    await expect(page.getByLabel('Email address')).toBeFocused();
    await page.keyboard.type(user.email);
    await page.keyboard.press('Tab');
    await expect(page.getByLabel('Password', { exact: true })).toBeFocused();
    await page.keyboard.type(user.password);
    await page.keyboard.press('Enter');

    await expect(dock(page)).toBeVisible();
    await expect(page).toHaveURL((url) => url.pathname === '/');
  });

  test('at 360 px the sign-in page fits and works', async ({ page, request }) => {
    const user = await newUser(request);
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto('/sign-in');

    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    const fits = await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    );
    expect(fits).toBe(true);
    for (const control of [
      page.getByLabel('Email address'),
      page.getByLabel('Password', { exact: true }),
      page.getByRole('button', { name: 'Sign in' }),
    ]) {
      const box = await control.boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= 360).toBe(true);
    }
    await page.screenshot({ path: 'test-results/sign-in-360.png' });

    await signInThroughForm(page, user);
    await expect(dock(page)).toBeVisible();
    await page.screenshot({ path: 'test-results/frame-360.png' });
  });
});

test.describe('the frame', () => {
  test('a signed-in User sees the dock with the places', async ({ page, request }) => {
    const user = await newUser(request);
    await signedIn(page, user);

    for (const name of ['Feed', 'Designers', 'Likes', 'Boards', user.displayName, 'Sign out']) {
      await expect(
        dock(page).getByRole(name === 'Sign out' ? 'button' : 'link', { name }),
      ).toBeVisible();
    }
    await expect(dock(page).getByRole('link', { name: 'Feed' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await page.screenshot({ path: 'test-results/frame-desktop.png' });
  });

  test('Sign out ends the session from any page', async ({ page, request }) => {
    const user = await newUser(request);
    await signedIn(page, user, '/boards');
    await expect(page).toHaveURL(/\/boards$/);

    await dock(page).getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(dock(page)).toBeHidden();
    const me = await page.request.get('/api/me');
    expect(me.status()).toBe(401);

    await page.goto('/likes');
    await expect(page).toHaveURL(/\/sign-in\?next=%2Flikes$/);
  });

  test('a path the UI does not know shows "not found"', async ({ page, request }) => {
    const user = await newUser(request);
    await signedIn(page, user);
    await page.goto('/no/such/page');
    await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
    await expect(dock(page)).toBeVisible();
    await page.screenshot({ path: 'test-results/not-found-desktop.png' });
  });

  test('an ended session goes to sign-in and comes back', async ({ page, request, context }) => {
    const user = await newUser(request);
    await signedIn(page, user);

    await context.clearCookies();
    await dock(page).getByRole('link', { name: 'Likes' }).click();
    await expect(page).toHaveURL(/\/sign-in\?next=%2Flikes$/);
    await expect(page.getByText('Your session ended')).toBeVisible();

    await signInThroughForm(page, user);
    await expect(page).toHaveURL(/\/likes$/);
    await expect(dock(page)).toBeVisible();
  });

  test('a site that does not answer offers to try again', async ({ page, request }) => {
    const user = await newUser(request);
    await signedIn(page, user);

    await page.route('**/api/me', (route) => route.abort());
    await dock(page).getByRole('link', { name: 'Boards' }).click();
    await expect(page.getByText('The site didn’t answer')).toBeVisible();

    await page.unroute('**/api/me');
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('heading', { name: 'Boards' })).toBeVisible();
    await expect(page).toHaveURL(/\/boards$/);
  });
});
