// The Designer index, its search, and a Designer's page, as a User sees them:
// the real stack answers, and where it cannot fail or page on demand the test
// answers for it.

import { expect, test } from '@playwright/test';
import { newUser, signedIn } from './support.js';

/** The catalogue's own error body. @param {string} code */
const error = (code) => ({ error: { code, message: code } });

const SAMPLE_DESIGNERS = [
  'Aurora Vale',
  'Bastien Roux',
  'Ciel Ito',
  'Delphine Marchetti',
  'Emeka Okafor',
];

test.describe('the Designers', () => {
  test.beforeEach(async ({ page, request }) => {
    await signedIn(page, await newUser(request));
  });

  test('the index lists every Designer A to Z, with letters, links and Covers', async ({
    page,
  }) => {
    await page.goto('/designers');
    await expect(page.getByRole('heading', { name: 'Designers', level: 1 })).toBeVisible();
    await expect(page.locator('.row .name')).toHaveText(SAMPLE_DESIGNERS);
    await expect(page.locator('.letter')).toHaveText(['A', 'B', 'C', 'D', 'E']);
    await expect(page.getByText('That’s every Designer.')).toBeVisible();
    await expect(page.locator('.row').first()).toHaveAttribute('href', /^\/designers\/\d+$/);
    await expect(page.locator('.row .thumb img').first()).toBeVisible();
  });

  test('the index pages by next_cursor, through a short page, to the end', async ({ page }) => {
    /** @type {(string | null)[]} */
    const cursors = [];
    /** @type {unknown[] | undefined} */
    let all;
    await page.route(/\/api\/designers(\?|$)/, async (route) => {
      const url = new URL(route.request().url());
      const cursor = url.searchParams.get('cursor');
      cursors.push(cursor);
      if (!all) all = (await (await route.fetch()).json()).items;
      const items = /** @type {unknown[]} */ (all);
      if (cursor === 'empty') return route.fulfill({ json: { items: [], next_cursor: 'at-2' } });
      const from = cursor ? Number(cursor.replace('at-', '')) : 0;
      const next = from + 2;
      const next_cursor = from === 0 ? 'empty' : next < items.length ? `at-${next}` : null;
      return route.fulfill({ json: { items: items.slice(from, next), next_cursor } });
    });
    await page.goto('/designers');
    await expect(page.locator('.row .name')).toHaveText(SAMPLE_DESIGNERS);
    await expect(page.getByText('That’s every Designer.')).toBeVisible();
    expect(cursors).toEqual([null, 'empty', 'at-2', 'at-4']);
  });

  test('a search ranks by the closeness of the name, keeps the text in the address, and Back restores it', async ({
    page,
  }) => {
    await page.goto('/designers');
    await expect(page.locator('.row')).toHaveCount(5);

    await page.getByLabel('Find one by name').fill('Marchetti');
    await expect(page).toHaveURL('/designers?q=Marchetti');
    await expect(page.locator('.row .name').first()).toHaveText('Delphine Marchetti');
    await expect(page.locator('.letter')).toHaveCount(0);
    // A search never comes back empty: every Designer is there, ranked.
    await expect(page.locator('.row')).toHaveCount(5);
    await expect(page.getByText('That’s every Designer, the closest name first.')).toBeVisible();

    await page.getByLabel('Find one by name').fill('Ciel');
    await expect(page).toHaveURL('/designers?q=Ciel');
    await expect(page.locator('.row .name').first()).toHaveText('Ciel Ito');

    await page.goBack();
    await expect(page).toHaveURL('/designers?q=Marchetti');
    await expect(page.getByLabel('Find one by name')).toHaveValue('Marchetti');
    await expect(page.locator('.row .name').first()).toHaveText('Delphine Marchetti');

    await page.goBack();
    await expect(page).toHaveURL('/designers');
    await expect(page.getByLabel('Find one by name')).toHaveValue('');
    await expect(page.locator('.row .name')).toHaveText(SAMPLE_DESIGNERS);
  });

  test('a search typed just before the User leaves does not push over the new address', async ({
    page,
  }) => {
    await page.goto('/designers');
    await expect(page.locator('.row').first()).toBeVisible();
    await page.getByLabel('Find one by name').fill('Ciel');
    // The address changes under the page, as when a navigation is drawn but not yet done.
    await page.evaluate(() => history.pushState(null, '', '/somewhere-else'));
    await page.waitForTimeout(600);
    expect(new URL(page.url()).pathname).toBe('/somewhere-else');
  });

  test('a search address opens searched, and clearing the text goes back to the index', async ({
    page,
  }) => {
    await page.goto('/designers?q=Okafor');
    await expect(page.getByLabel('Find one by name')).toHaveValue('Okafor');
    await expect(page.locator('.row .name').first()).toHaveText('Emeka Okafor');
    await page.getByLabel('Find one by name').fill('');
    await expect(page).toHaveURL('/designers');
    await expect(page.locator('.letter')).toHaveCount(5);
  });

  test('the search works by keyboard alone, with a visible focus', async ({ page }) => {
    await page.goto('/designers');
    await expect(page.locator('.row')).toHaveCount(5);
    const search = page.getByLabel('Find one by name');
    await page.keyboard.press('Tab');
    await expect(search).toBeFocused();
    const ring = await search.evaluate((node) => getComputedStyle(node).outlineStyle);
    expect(ring).not.toBe('none');
    await page.keyboard.type('Bastien');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL('/designers?q=Bastien');
    await expect(page.locator('.row .name').first()).toHaveText('Bastien Roux');
    // Tab goes on to the first Designer, and Enter opens it.
    await page.keyboard.press('Tab');
    await expect(page.locator('.row').first()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/designers\/\d+$/);
    await expect(page.getByRole('heading', { name: 'Bastien Roux', level: 1 })).toBeFocused();
  });

  test('the index and its search fit a 360 px screen', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto('/designers');
    await expect(page.locator('.row')).toHaveCount(5);
    await page.getByLabel('Find one by name').fill('Delphine');
    await expect(page.locator('.row .name').first()).toHaveText('Delphine Marchetti');
    await expect(page.getByText('That’s every Designer, the closest name first.')).toBeVisible();
    const wide = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(wide).toBe(false);
    await page.locator('.row').first().click();
    await expect(page.getByRole('heading', { name: 'Delphine Marchetti', level: 1 })).toBeVisible();
    const wideDesigner = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(wideDesigner).toBe(false);
  });

  test('a Designer shows its name, Cover and Collections, newest Season first', async ({
    page,
  }) => {
    await page.goto('/designers');
    await page.getByRole('link', { name: 'Aurora Vale' }).click();
    await expect(page).toHaveURL(/\/designers\/\d+$/);
    const heading = page.getByRole('heading', { name: 'Aurora Vale', level: 1 });
    await expect(heading).toBeFocused();
    await expect(page).toHaveTitle('Aurora Vale · runway');
    await expect(page.getByText('2 Collections, newest first.')).toBeVisible();

    const cover = page.locator('.head .cover');
    await expect(cover).toHaveAttribute('href', /^\/images\/\d+$/);
    await expect(cover.locator('img')).toHaveAttribute('alt', /^Aurora Vale, .+, Look \d+$/);

    const rows = page.locator('.collections .row');
    await expect(rows.locator('.season')).toHaveText([
      'Spring / Summer 2026',
      'Fall / Winter 2025',
    ]);
    await expect(rows.locator('.small')).toHaveText([
      'Ready-to-Wear · Women · Paris',
      'Ready-to-Wear · Women · Paris',
    ]);
    await expect(rows.first()).toHaveAttribute('href', /^\/collections\/\d+$/);
    await expect(rows.first().locator('.thumb img')).toBeVisible();
  });

  test('"see every image in the Feed" opens the Feed filtered by the Designer', async ({
    page,
  }) => {
    await page.goto('/designers');
    await page.getByRole('link', { name: 'Ciel Ito' }).click();
    await page.getByRole('link', { name: 'See every image of Ciel Ito in the Feed' }).click();
    await expect(page).toHaveURL(/^[^?]*\/\?designer=\d+&kind=all&order=newest$/);
    const alts = page.locator('.shot img');
    await expect(alts.first()).toBeVisible();
    // Ciel Ito has two Collections, of two Images each.
    await expect(alts).toHaveCount(4);
    for (const alt of await alts.evaluateAll((nodes) => nodes.map((n) => n.getAttribute('alt')))) {
      expect(alt?.startsWith('Ciel Ito, ')).toBe(true);
    }
  });

  test('an unknown Designer is "not found"', async ({ page }) => {
    await page.goto('/designers/999999');
    await expect(page.getByRole('heading', { name: 'Not found', level: 1 })).toBeAttached();
    await expect(page.getByText('There’s no such Designer')).toBeVisible();
    await page.getByRole('link', { name: 'Open the Designers' }).click();
    await expect(page).toHaveURL('/designers');
  });

  test('an id merged into another Designer shows the survivor at its own address', async ({
    page,
  }) => {
    await page.goto('/designers');
    const href = await page.getByRole('link', { name: 'Aurora Vale' }).getAttribute('href');
    const survivor = /** @type {string} */ (href).split('/').pop();
    await page.route('**/api/designers/777', async (route) => {
      const real = await (await page.request.get(`/api/designers/${survivor}`)).json();
      await route.fulfill({ json: real });
    });
    await page.goto('/designers/777');
    await expect(page.getByRole('heading', { name: 'Aurora Vale', level: 1 })).toBeVisible();
    await expect(page).toHaveURL(`/designers/${survivor}`);
  });

  test('a Designer with no Cover, and a Collection with none, show "No image to show"', async ({
    page,
  }) => {
    await page.route('**/api/designers/1', async (route) => {
      const real = await (await route.fetch()).json();
      real.cover = null;
      real.collections[0].cover = null;
      await route.fulfill({ json: real });
    });
    await page.goto('/designers/1');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('.head .cover')).toHaveCount(0);
    await expect(page.locator('.collections .thumb.none')).toHaveText('No image to show');
  });

  for (const [status, code, words] of /** @type {const} */ ([
    [502, 'catalogue_failure', 'The catalogue isn’t answering right now.'],
    [504, 'catalogue_timeout', 'The catalogue took too long to answer.'],
  ])) {
    test(`a Designer page that gets a ${status} says so, and Try again works`, async ({ page }) => {
      let fail = true;
      await page.route('**/api/designers/1', (route) =>
        fail ? route.fulfill({ status, json: error(code) }) : route.continue(),
      );
      await page.goto('/designers/1');
      await expect(page.getByText(words)).toBeVisible();
      fail = false;
      await page.getByRole('button', { name: 'Try again' }).click();
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.locator('.collections .row').first()).toBeVisible();
    });

    test(`the index that gets a ${status} says so, and Try again works`, async ({ page }) => {
      let fail = true;
      await page.route(/\/api\/designers(\?|$)/, (route) =>
        fail ? route.fulfill({ status, json: error(code) }) : route.continue(),
      );
      await page.goto('/designers');
      await expect(page.getByText(words)).toBeVisible();
      fail = false;
      await page.getByRole('button', { name: 'Try again' }).click();
      await expect(page.locator('.row')).toHaveCount(5);
    });
  }
});
