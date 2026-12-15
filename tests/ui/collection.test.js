// A Collection, as a User sees it: its details, its show as one long exposure,
// and its Image Collections by kind, in either view.

import { expect, test } from '@playwright/test';
import { newUser, signedIn } from './support.js';

/**
 * @typedef {{ id: number, kind: string }} SampleImageCollection
 * @typedef {{
 *   id: number,
 *   designer: { id: number, name: string },
 *   image_collections: SampleImageCollection[],
 * }} SampleCollection
 */

/**
 * The Collections of the sample catalogue, as the API gives them: one with a
 * runway and a details Image Collection, and one with no runway Image Collection.
 *
 * @param {import('@playwright/test').Page} page
 */
async function sampleCollections(page) {
  /** @type {{ items: { collection: { id: number } }[] }} */
  const feed = await (
    await page.request.get('/api/images', { params: { kind: 'all', order: 'newest' } })
  ).json();
  const ids = [...new Set(feed.items.map((i) => i.collection.id))];
  /** @type {SampleCollection[]} */
  const all = await Promise.all(
    ids.map(async (id) => (await page.request.get(`/api/collections/${id}`)).json()),
  );
  const kinds = (/** @type {SampleCollection} */ c) => c.image_collections.map((s) => s.kind);
  const rich = all.find((c) => kinds(c).includes('runway') && kinds(c).includes('details'));
  const noRunway = all.find((c) => !kinds(c).includes('runway'));
  expect(rich, 'a Collection with a runway and a details Image Collection').toBeTruthy();
  expect(noRunway, 'a Collection with no runway Image Collection').toBeTruthy();
  if (!rich || !noRunway) throw new Error('the sample catalogue lacks a needed Collection');
  return { rich, noRunway };
}

/**
 * Answers an Image Collection's Images with `count` Images in show order,
 * made from the first real one.
 *
 * @param {import('@playwright/test').Page} page
 * @param {number} count
 */
async function longShow(page, count) {
  await page.route(/\/api\/image-collections\/\d+\/images/, async (route) => {
    const real = await (await route.fetch()).json();
    const items = Array.from({ length: count }, (_, position) => ({
      ...real.items[0],
      id: 9000 + position,
      position,
    }));
    return route.fulfill({ json: { items, next_cursor: null } });
  });
}

test.describe('a Collection', () => {
  /** @type {{ rich: SampleCollection, noRunway: SampleCollection }} */
  let samples;

  test.beforeEach(async ({ page, request }) => {
    await signedIn(page, await newUser(request));
    samples = await sampleCollections(page);
  });

  test('shows its Designer, Season, Category, Gender and City, and its Image Collections by kind', async ({
    page,
  }) => {
    const { rich } = samples;
    await page.goto(`/collections/${rich.id}`);
    await expect(page.getByRole('heading', { level: 1 })).not.toBeEmpty();
    await expect(page.locator('.page.collection .sub.top a')).toHaveText(rich.designer.name);
    await expect(page.locator('.page.collection .sub.top a')).toHaveAttribute(
      'href',
      `/designers/${rich.designer.id}`,
    );
    await expect(page.locator('.head .sub:not(.top)')).toHaveText(/^[^·]+ · [^·]+ · .+$/);
    await expect(page).toHaveTitle(new RegExp(`^${rich.designer.name}, .+ · runway$`));

    const tabs = page.getByRole('navigation', { name: 'Image Collections' }).getByRole('link');
    await expect(tabs).toHaveText(['Runway', 'Details']);
    // It opens on the show, with its address left as it was.
    await expect(tabs.first()).toHaveAttribute('aria-current', 'page');
    await expect(page).toHaveURL(`/collections/${rich.id}`);
  });

  test('opens on its show as one long exposure, each Image at 1/(n + 1)', async ({ page }) => {
    await longShow(page, 5);
    await page.goto(`/collections/${samples.rich.id}`);
    const stack = page.getByRole('img', { name: 'Looks 1 to 5, laid over each other' });
    await expect(stack).toBeVisible();
    await expect(page.getByText('Looks 1 to 5, laid over each other')).toBeVisible();
    const layers = stack.locator('img');
    await expect(layers).toHaveCount(5);
    const opacities = await layers.evaluateAll((nodes) =>
      nodes.map((n) => Number(getComputedStyle(n).opacity)),
    );
    expect(opacities).toEqual([1, 1 / 2, 1 / 3, 1 / 4, 1 / 5].map((o) => expect.closeTo(o, 3)));
    // The CSSOM sets it, so the page needs no inline style attribute from markup.
    const violations = await page.evaluate(
      () => document.querySelectorAll('[style*="opacity"]').length,
    );
    expect(violations).toBe(5);
  });

  test('the exposure is calmed under reduced motion', async ({ page }) => {
    await page.goto(`/collections/${samples.rich.id}`);
    await expect(page.locator('.exposure .stack')).toBeVisible();
    expect(
      await page.locator('.exposure .stack').evaluate((n) => getComputedStyle(n).animationName),
    ).toBe('expose');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(
      await page.locator('.exposure .stack').evaluate((n) => getComputedStyle(n).animationName),
    ).toBe('none');
  });

  test('lists the Images of the show in show order, in the Grid and One at a time', async ({
    page,
  }) => {
    await longShow(page, 5);
    await page.goto(`/collections/${samples.rich.id}`);
    const looks = ['Look 1', 'Look 2', 'Look 3', 'Look 4', 'Look 5'];
    const alts = (/** @type {string} */ selector) =>
      page
        .locator(`${selector} img`)
        .evaluateAll((nodes) => nodes.map((n) => (n.getAttribute('alt') ?? '').split(', ').at(-1)));
    await expect(page.locator('.items.grid .shot')).toHaveCount(5);
    expect(await alts('.items.grid .shot')).toEqual(looks);

    await page.getByRole('button', { name: 'One at a time' }).click();
    await expect(page.locator('.items.one .frame')).toHaveCount(5);
    expect(await alts('.items.one .frame')).toEqual(looks);
    // The exposure stays through a switch of views.
    await expect(page.locator('.exposure .stack img')).toHaveCount(5);
    await page.getByRole('button', { name: 'Grid', exact: true }).click();
    await expect(page.locator('.items.grid .shot')).toHaveCount(5);
  });

  test('choosing an Image Collection keeps ic in the address, through reload and Back', async ({
    page,
  }) => {
    const { rich } = samples;
    const [runway, details] = rich.image_collections;
    await page.goto(`/collections/${rich.id}`);
    await expect(page.locator('.shot')).not.toHaveCount(0);
    const runwayIds = await page.locator('.shot').evaluateAll((n) => n.map((s) => s.dataset.id));

    await page.getByRole('link', { name: 'Details', exact: true }).click();
    await expect(page).toHaveURL(`/collections/${rich.id}?ic=${details.id}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    await expect(page.getByRole('link', { name: 'Details', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.locator('.shot')).not.toHaveCount(0);
    const detailIds = await page.locator('.shot').evaluateAll((n) => n.map((s) => s.dataset.id));
    expect(detailIds).not.toEqual(runwayIds);
    // The Images are those of that Image Collection, as the API lists them, in order.
    /** @type {{ items: { id: number }[] }} */
    const api = await (
      await page.request.get(`/api/image-collections/${details.id}/images`)
    ).json();
    expect(detailIds).toEqual(api.items.map((i) => String(i.id)));
    await expect(page.locator('.exposure figcaption')).toContainText(/Details|Look/);

    await page.reload();
    await expect(page).toHaveURL(`/collections/${rich.id}?ic=${details.id}`);
    await expect(page.locator('.shot')).toHaveCount(detailIds.length);

    await page.goBack();
    await expect(page).toHaveURL(`/collections/${rich.id}`);
    await expect(page.getByRole('link', { name: 'Runway', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.locator('.shot')).toHaveCount(runwayIds.length);
    expect(runway.kind).toBe('runway');
  });

  test('a Collection with no runway Image Collection opens on its first', async ({ page }) => {
    const { noRunway } = samples;
    await page.goto(`/collections/${noRunway.id}`);
    await expect(page.locator('.shot')).not.toHaveCount(0);
    await expect(page.locator('.tabs a[aria-current="page"]')).toHaveCount(1);
  });

  test('an unknown Collection is not found', async ({ page }) => {
    await page.goto('/collections/99999999');
    await expect(page.getByRole('heading', { name: 'Not found' })).toBeAttached();
    await expect(page).toHaveTitle('Not found · runway');
    await expect(page.getByRole('link', { name: 'Open the Feed' })).toBeVisible();
  });

  test('a bad ic says the link is wrong and offers the Collection without it', async ({ page }) => {
    const { rich } = samples;
    for (const bad of ['99999999', 'nope']) {
      await page.goto(`/collections/${rich.id}?ic=${bad}`);
      await expect(page.getByText('Wrong link').first()).toBeAttached();
      await expect(page.getByText(/This link is wrong/)).toBeVisible();
      await expect(page.locator('.shot')).toHaveCount(0);
      await page.getByRole('link', { name: 'Open the Collection without it' }).click();
      await expect(page).toHaveURL(`/collections/${rich.id}`);
      await expect(page.locator('.shot')).not.toHaveCount(0);
    }
  });

  test('a catalogue failure offers Try again', async ({ page }) => {
    const { rich } = samples;
    let fail = true;
    await page.route(/\/api\/collections\/\d+$/, (route) =>
      fail
        ? route.fulfill({
            status: 502,
            json: { error: { code: 'catalogue_failure', message: 'down' } },
          })
        : route.continue(),
    );
    await page.goto(`/collections/${rich.id}`);
    await expect(page.getByText('The catalogue isn’t answering right now.')).toBeVisible();
    fail = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.locator('.page.collection h1')).toBeAttached();
    await expect(page.locator('.shot')).not.toHaveCount(0);
  });

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 360, height: 740 }, hasTouch: true });

    test('fits 360 px wide, the exposure under the words', async ({ page }) => {
      await page.goto(`/collections/${samples.rich.id}`);
      await expect(page.locator('.exposure .stack')).toBeVisible();
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(width).toBeLessThanOrEqual(360);
      const words = await page.locator('.head .words').boundingBox();
      const exposure = await page.locator('.exposure').boundingBox();
      expect(exposure?.y).toBeGreaterThanOrEqual((words?.y ?? 0) + (words?.height ?? 0) - 1);
    });
  });
});
