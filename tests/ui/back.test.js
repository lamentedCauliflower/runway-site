// Back and Forward on a list of Images: the same shuffle, the same loaded
// Images, the same view and filters, and the same scroll position, after
// opening an Image or leaving by any link. A fresh open of the Feed starts a new
// shuffle.

import { expect, test } from '@playwright/test';
import { newUser, signedIn } from './support.js';

/**
 * @typedef {import('@playwright/test').Page} Page
 * @typedef {{ collection: { designer: { id: number } } }} Image
 */

/**
 * A Feed of the sample catalogue's Images that is shuffled whenever it is
 * opened (a request with no cursor), paged by `size`, and filtered by
 * `designer`: a cursor goes on in the shuffle it came from, as the real one
 * does. The real answer is fetched once, so the Images are the catalogue's own.
 *
 * @param {Page} page
 * @param {number} size
 * @param {{ failing: boolean }} [gate] While `failing`, a page after the first fails.
 * @returns {Promise<URL[]>} The requests, as they came.
 */
async function shuffled(page, size, gate = { failing: false }) {
  /** @type {URL[]} */
  const requests = [];
  /** @type {Image[] | undefined} */
  let all;
  /** The order of the shuffle each cursor belongs to. @type {Map<string, Image[]>} */
  const shuffles = new Map();
  let opened = 0;
  await page.route(/\/api\/images(\?|$)/, async (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    if (!all) all = (await (await route.fetch()).json()).items;
    const cursor = url.searchParams.get('cursor');
    if (cursor && gate.failing)
      return route.fulfill({
        status: 500,
        json: { error: { code: 'internal', message: 'internal' } },
      });
    /** @type {Image[]} */
    let order;
    let from = 0;
    let name = '';
    if (cursor) {
      [name] = cursor.split(':');
      from = Number(cursor.split(':')[1]);
      order = shuffles.get(name) ?? [];
    } else {
      name = `s${++opened}`;
      const designer = url.searchParams.get('designer');
      order = (all ?? [])
        .filter((image) => !designer || String(image.collection.designer.id) === designer)
        .map((image) => ({ image, at: Math.random() }))
        .sort((a, b) => a.at - b.at)
        .map(({ image }) => image);
      shuffles.set(name, order);
    }
    const next = from + size;
    return route.fulfill({
      json: {
        items: order.slice(from, next),
        next_cursor: next < order.length ? `${name}:${next}` : null,
      },
    });
  });
  return requests;
}

/**
 * The ids of the Images the list holds, in their order.
 *
 * @param {Page} page
 * @returns {Promise<string[]>}
 */
function ids(page) {
  return page
    .locator('.items > [data-id]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-id') ?? ''));
}

/** @param {Page} page */
const scrolled = (page) => page.evaluate(() => Math.round(scrollY));

/**
 * Scrolls to the end, until every Image has come and the page's bottom is
 * reached, and waits for the scroll to settle. Where the Images sit in the
 * Grid depends on the shuffle, so nothing here assumes where one is.
 *
 * @param {Page} page
 * @param {number} count How many Images there are.
 */
async function scrollToEnd(page, count) {
  await expect
    .poll(async () => {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      return page.locator('.items > [data-id]').count();
    })
    .toBe(count);
  let last = Number.NaN;
  await expect
    .poll(async () => {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const now = await scrolled(page);
      const settled = now === last && now > 0;
      last = now;
      return settled;
    })
    .toBe(true);
}

/**
 * The `data-id` of an Image whose picture is on screen now, to open it.
 *
 * @param {Page} page
 */
async function onScreen(page) {
  const id = await page.locator('.items > [data-id] a.pic').evaluateAll((links) => {
    const box = (/** @type {Element} */ node) => node.getBoundingClientRect();
    // A picture fully on screen if there is one, else any that shows at all.
    const link =
      links.findLast((node) => box(node).top >= 0 && box(node).bottom <= innerHeight) ??
      links.findLast((node) => box(node).bottom > 0 && box(node).top < innerHeight);
    return link?.closest('[data-id]')?.getAttribute('data-id') ?? null;
  });
  expect(id).not.toBeNull();
  return String(id);
}

test.describe('Back to a list', () => {
  test.use({ viewport: { width: 640, height: 640 } });

  test.beforeEach(async ({ page, request }) => {
    await signedIn(page, await newUser(request));
    // The Feed that sign-in opens has come, so no request of it lands on a test's own.
    await expect(page.locator('.shot')).toHaveCount(10);
  });

  for (const [view, items, button] of /** @type {const} */ ([
    ['the Grid', '.items.grid', 'Grid'],
    ['One at a time', '.items.one', 'One at a time'],
  ])) {
    test(`${view}: Back, then Forward, then Back again, shows the same shuffle at the same scroll, with focus on the opened Image`, async ({
      page,
    }) => {
      const requests = await shuffled(page, 4);
      await page.goto('/');
      await page.getByRole('button', { name: button, exact: true }).click();
      await expect(page.locator(items)).toBeVisible();
      await scrollToEnd(page, 10);
      const order = await ids(page);
      // Where the User leaves the list: a click may still scroll its link into view.
      await page.evaluate(() => {
        addEventListener('click', () => Object.assign(window, { leftAt: Math.round(scrollY) }), {
          capture: true,
        });
      });
      const asked = requests.length;

      const opened = await onScreen(page);
      await page.locator(`[data-id="${opened}"] a.pic`).click({ position: { x: 20, y: 20 } });
      await expect(page).toHaveURL(`/images/${opened}`);
      const at = await page.evaluate(
        () => /** @type {Window & { leftAt?: number }} */ (window).leftAt,
      );
      expect(at).toBeGreaterThan(0);
      await page.goBack();

      await expect(page).toHaveURL('/');
      await expect(page.locator('.items > [data-id]')).toHaveCount(10);
      expect(await ids(page)).toEqual(order);
      await expect.poll(() => scrolled(page)).toBe(at);
      await expect(page.locator(`[data-id="${opened}"] a.pic`)).toBeFocused();
      await expect(page.getByRole('button', { name: button, exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      // Nothing was asked for again.
      expect(requests).toHaveLength(asked);

      await page.goForward();
      await expect(page).toHaveURL(`/images/${opened}`);
      await page.goBack();
      await expect(page.locator('.items > [data-id]')).toHaveCount(10);
      expect(await ids(page)).toEqual(order);
      await expect.poll(() => scrolled(page)).toBe(at);
      await expect(page.locator(`[data-id="${opened}"] a.pic`)).toBeFocused();
      expect(requests).toHaveLength(asked);
    });
  }

  test('a list that Back finds part-way goes on from its cursor, in the same shuffle', async ({
    page,
  }) => {
    const gate = { failing: true };
    const requests = await shuffled(page, 4, gate);
    await page.goto('/');
    await expect(page.locator('.shot')).toHaveCount(4);
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    const before = await ids(page);
    await page.getByRole('link', { name: 'Likes' }).click();
    gate.failing = false;
    await page.goBack();
    // The rest of the shuffle the first four came from, asked for by its cursor.
    await expect(page.locator('.shot')).toHaveCount(10);
    expect((await ids(page)).slice(0, 4)).toEqual(before);
    expect(requests.filter((url) => !url.searchParams.get('cursor'))).toHaveLength(1);
  });

  test('Back after a filter change shows the filtered list, and Back again the list before it', async ({
    page,
  }) => {
    await shuffled(page, 4);
    await page.goto('/');
    await expect(page.locator('.shot')).toHaveCount(10);
    const first = await ids(page);
    const designer = (await page.locator('.shot .who a').first().getAttribute('href'))?.split(
      '/',
    )[2];

    // A filter is an address of the Feed: follow one as a link.
    await page.evaluate((id) => {
      const link = document.createElement('a');
      link.href = `/?designer=${id}`;
      link.textContent = 'filter';
      link.id = 'filter-link';
      document.body.append(link);
    }, designer);
    await page.locator('#filter-link').dispatchEvent('click');
    await expect(page).toHaveURL(`/?designer=${designer}`);
    await expect(page.locator('.shot')).not.toHaveCount(10);
    await expect(page.getByText('That’s every Image that fits.')).toBeVisible();
    const filtered = await ids(page);
    expect(filtered.length).toBeGreaterThan(0);
    const opened = filtered[0];
    await page.locator(`[data-id="${opened}"] a.pic`).click({ position: { x: 20, y: 20 } });
    await expect(page).toHaveURL(`/images/${opened}`);

    await page.goBack();
    await expect(page).toHaveURL(`/?designer=${designer}`);
    await expect(page.locator('.shot')).toHaveCount(filtered.length);
    expect(await ids(page)).toEqual(filtered);

    await page.goBack();
    await expect(page).toHaveURL('/');
    await expect(page.locator('.shot')).toHaveCount(10);
    expect(await ids(page)).toEqual(first);
  });

  test('opening the Feed from the dock starts a new shuffle, at the top', async ({ page }) => {
    const requests = await shuffled(page, 4);
    await page.goto('/');
    await scrollToEnd(page, 10);
    const order = await ids(page);
    const opens = () => requests.filter((url) => !url.searchParams.get('cursor')).length;
    const before = opens();

    await page.getByRole('link', { name: 'Feed', exact: true }).click();
    await expect.poll(opens).toBe(before + 1);
    await expect(page.locator('.items > [data-id]')).toHaveCount(10);
    expect(await scrolled(page)).toBe(0);
    expect(await ids(page)).not.toEqual(order);
  });

  test('a reload starts a new shuffle', async ({ page }) => {
    const requests = await shuffled(page, 4);
    await page.goto('/');
    await expect(page.locator('.items > [data-id]')).toHaveCount(10);
    await page.reload();
    await expect(page.locator('.items > [data-id]')).toHaveCount(10);
    // Each load of the Feed asked for its three pages: nothing was kept over the reload.
    expect(requests.filter((url) => !url.searchParams.get('cursor'))).toHaveLength(2);
  });
});
