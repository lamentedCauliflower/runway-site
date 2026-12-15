// The two views of a list of Images, Grid and One at a time, switched from the
// dock: the place is kept, the choice is remembered and nothing loads again.

import { expect, test } from '@playwright/test';
import { newUser, signedIn } from './support.js';

/**
 * The Images on the screen, as their ids, topmost first.
 *
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string[]>}
 */
function onScreen(page) {
  return page.locator('.items > [data-id]').evaluateAll((nodes) =>
    nodes
      .map((node) => {
        const { top, bottom } = node.getBoundingClientRect();
        return { id: node.getAttribute('data-id') ?? '', top, bottom };
      })
      .filter((box) => box.bottom > 80 && box.top < innerHeight)
      .sort((a, b) => a.top - b.top)
      .map((box) => box.id),
  );
}

/**
 * Scrolls the `n`-th Image of the list to the top of the screen.
 *
 * @param {import('@playwright/test').Page} page
 * @param {number} n
 */
async function bringToTop(page, n) {
  const image = page.locator('.items > [data-id]').nth(n);
  await image.evaluate((node) => node.scrollIntoView({ block: 'start' }));
  // Wait for the scroll to settle (a snap may still move it) with the Image on screen.
  let last = Number.NaN;
  await expect
    .poll(async () => {
      const top = await image.evaluate((node) => Math.round(node.getBoundingClientRect().top));
      const settled = top === last && top > -600 && top < 600;
      last = top;
      return settled;
    })
    .toBe(true);
}

const grid = (/** @type {import('@playwright/test').Page} */ page) =>
  page.getByRole('button', { name: 'Grid', exact: true });
const one = (/** @type {import('@playwright/test').Page} */ page) =>
  page.getByRole('button', { name: 'One at a time' });

test.describe('the views of the Feed', () => {
  test.use({ viewport: { width: 640, height: 640 } });

  test.beforeEach(async ({ page, request }) => {
    await signedIn(page, await newUser(request));
  });

  test('opens on the Grid, with the switch in the dock and its buttons pressed to show it', async ({
    page,
  }) => {
    await expect(page.locator('.items.grid .shot')).toHaveCount(10);
    await expect(grid(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(one(page)).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByRole('group', { name: 'See the Images' })).toBeVisible();
    expect(await page.locator('#dock .views').count()).toBe(1);
  });

  test('switching either way keeps the Image in view, over the same Images and with no reload', async ({
    page,
  }) => {
    await expect(page.locator('.shot')).toHaveCount(10);
    /** @type {string[]} */
    const requests = [];
    page.on('request', (request) => requests.push(request.url()));
    const ids = await page.locator('.shot').evaluateAll((n) => n.map((s) => s.dataset.id));

    await one(page).click();
    await expect(page.locator('.items.one .frame')).toHaveCount(10);
    await expect(one(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(grid(page)).toHaveAttribute('aria-pressed', 'false');
    // The same Images in the same order.
    expect(await page.locator('.frame').evaluateAll((n) => n.map((f) => f.dataset.id))).toEqual(
      ids,
    );

    await bringToTop(page, 6);
    const before = await onScreen(page);
    expect(before).toContain(ids[6]);
    await grid(page).click();
    await expect(page.locator('.items.grid .shot')).toHaveCount(10);
    expect(await onScreen(page)).toContain(before[0]);
    expect(await page.evaluate(() => scrollY)).toBeGreaterThan(100);

    await bringToTop(page, 3);
    const gridBefore = await onScreen(page);
    await one(page).click();
    await expect(page.locator('.items.one .frame')).toHaveCount(10);
    await page.waitForTimeout(200);
    expect(await onScreen(page)).toContain(gridBefore[0]);

    // No call to the API: the Images that came are the ones drawn again.
    expect(requests.filter((url) => url.includes('/api/'))).toEqual([]);
  });

  test('the choice survives a reload and a new tab, and the Grid can be chosen again', async ({
    page,
    context,
  }) => {
    await expect(page.locator('.shot')).toHaveCount(10);
    await one(page).click();
    await expect(page.locator('.items.one')).toBeVisible();

    await page.reload();
    await expect(page.locator('.items.one .frame')).toHaveCount(10);
    await expect(one(page)).toHaveAttribute('aria-pressed', 'true');

    const tab = await context.newPage();
    await tab.goto('/');
    await expect(tab.locator('.items.one .frame')).toHaveCount(10);
    await expect(one(tab)).toHaveAttribute('aria-pressed', 'true');
    await tab.close();

    await grid(page).click();
    await page.reload();
    await expect(page.locator('.items.grid .shot')).toHaveCount(10);
    await expect(grid(page)).toHaveAttribute('aria-pressed', 'true');
  });

  test('the switch works from the keyboard', async ({ page }) => {
    await expect(page.locator('.shot')).toHaveCount(10);
    await one(page).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.items.one .frame')).toHaveCount(10);
    await expect(one(page)).toBeFocused();
    await expect(one(page)).toHaveAttribute('aria-pressed', 'true');

    // Shift+Tab to the other button, Space to press it.
    await page.keyboard.press('Shift+Tab');
    await expect(grid(page)).toBeFocused();
    await page.keyboard.press('Space');
    await expect(page.locator('.items.grid .shot')).toHaveCount(10);
    await expect(grid(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(grid(page)).toBeFocused();
  });

  test('shows the full Image with its space reserved, the thumbnail behind it and the count while it loads', async ({
    page,
  }) => {
    const first = await (await page.request.get('/api/images')).json();
    /** @type {{ id: number, renditions: { full: { url: string }, thumbnail: { url: string } } }[]} */
    const items = first.items;
    const fulls = new Set(items.map((item) => item.renditions.full.url));
    /** @type {(() => void)[]} */
    const held = [];
    let hold = true;
    await page.route(/\/v1\/renditions\//, (route) => {
      if (!hold || !fulls.has(route.request().url())) return route.continue();
      held.push(() => route.continue());
    });
    await page.goto('/');
    await expect(page.locator('.shot')).toHaveCount(10);
    await one(page).click();
    const frame = page.locator('.frame').first();
    await expect(frame).toBeVisible();
    const pic = frame.locator('.pic');

    // The thumbnail shows behind the full Rendition, and the count runs.
    await expect(frame.locator('.timer')).toBeVisible();
    await expect(frame.locator('.timer .s')).not.toHaveText('0.0 s');
    const id = Number(await frame.getAttribute('data-id'));
    const image = items.find((item) => item.id === id);
    const ground = await pic.evaluate((node) => getComputedStyle(node).backgroundImage);
    expect(ground).toMatch(/^url\(".*\/v1\/renditions\/.+"\)$/);
    expect(ground.slice(5, -2)).toBe(image?.renditions.thumbnail.url);

    // Its space is the full Rendition's own shape before a byte of it arrives.
    const attributes = await frame.locator('img').evaluate((node) => ({
      width: Number(node.getAttribute('width')),
      height: Number(node.getAttribute('height')),
    }));
    const box = await pic.boundingBox();
    expect((box?.width ?? 0) / (box?.height ?? 1)).toBeCloseTo(
      attributes.width / attributes.height,
      2,
    );
    expect(await frame.locator('img').getAttribute('alt')).toMatch(/^.+, .+ \d{4}, Look \d+$/);

    hold = false;
    for (const release of held) release();
    await expect(frame.locator('.timer')).toHaveCount(0);
    const after = await pic.boundingBox();
    expect(after).toEqual(box);
  });

  test('pages endlessly as the Grid does, to the end', async ({ page }) => {
    /** @type {unknown[] | undefined} */
    let all;
    let calls = 0;
    await page.route(/\/api\/images(\?|$)/, async (route) => {
      calls++;
      if (!all) all = (await (await route.fetch()).json()).items;
      const items = /** @type {unknown[]} */ (all);
      const from = Number(new URL(route.request().url()).searchParams.get('cursor') ?? 0);
      const next = from + 3;
      return route.fulfill({
        json: {
          items: items.slice(from, next),
          next_cursor: next < items.length ? `${next}` : null,
        },
      });
    });
    await page.goto('/');
    await expect(page.locator('.shot')).not.toHaveCount(0);
    await one(page).click();
    await expect(page.locator('.items.one')).toBeVisible();

    await expect
      .poll(async () => {
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        return page.locator('.frame').count();
      })
      .toBe(10);
    await expect(page.getByText('That’s every Image that fits.')).toBeVisible();
    expect(calls).toBeGreaterThan(1);
  });
});

test.describe('One at a time on a phone', () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true });

  test('fits from 360 px wide', async ({ page, request }) => {
    await signedIn(page, await newUser(request));
    await expect(page.locator('.shot')).toHaveCount(10);
    await one(page).click();
    await expect(page.locator('.frame')).toHaveCount(10);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
    const boxes = await page
      .locator('.frame .pic')
      .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().toJSON()));
    for (const box of boxes) {
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(360);
    }
    await expect(page.locator('#dock .views')).toBeVisible();
  });
});

test.describe('the Feed lets go of what it watches', () => {
  test.use({ viewport: { width: 640, height: 640 } });

  test.beforeEach(async ({ page, request }) => {
    // Counts the observers that are still watching something, in `data-live-observers` on <html>.
    await page.addInitScript(() => {
      /** @type {Set<object>} */
      const live = new Set();
      const show = () => {
        document.documentElement.dataset.liveObservers = String(live.size);
      };
      show();
      /**
       * @param {typeof IntersectionObserver} Real
       * @returns {typeof IntersectionObserver}
       */
      const countIntersection = (Real) =>
        class extends Real {
          /** @param {Element} target */
          observe(target) {
            live.add(this);
            show();
            super.observe(target);
          }
          disconnect() {
            live.delete(this);
            show();
            super.disconnect();
          }
        };
      /**
       * @param {typeof ResizeObserver} Real
       * @returns {typeof ResizeObserver}
       */
      const countResize = (Real) =>
        class extends Real {
          /**
           * @param {Element} target
           * @param {ResizeObserverOptions} [options]
           */
          observe(target, options) {
            live.add(this);
            show();
            super.observe(target, options);
          }
          disconnect() {
            live.delete(this);
            show();
            super.disconnect();
          }
        };
      window.IntersectionObserver = countIntersection(window.IntersectionObserver);
      window.ResizeObserver = countResize(window.ResizeObserver);
    });
    await signedIn(page, await newUser(request));
  });

  const live = async (/** @type {import('@playwright/test').Page} */ page) =>
    Number(await page.locator('html').getAttribute('data-live-observers'));

  test('switching views back and forth leaves no observer of an old view behind', async ({
    page,
  }) => {
    await expect(page.locator('.shot')).toHaveCount(10);
    const before = await live(page);
    for (let round = 0; round < 3; round++) {
      await one(page).click();
      await expect(page.locator('.items.one .frame')).toHaveCount(10);
      await grid(page).click();
      await expect(page.locator('.items.grid .shot')).toHaveCount(10);
    }
    expect(await live(page)).toBe(before);
  });

  test('leaving the Feed removes its observers and listeners, and a view chosen later draws nothing', async ({
    page,
  }) => {
    await expect(page.locator('.shot')).toHaveCount(10);
    expect(await live(page)).toBeGreaterThan(0);

    await page.getByRole('link', { name: 'Boards' }).click();
    await expect(page.locator('#dock .views')).toHaveCount(0);
    expect(await live(page)).toBe(0);

    // A leaked listener would draw a list off the page, and watch it.
    await page.evaluate(() => dispatchEvent(new CustomEvent('runway:view', { detail: 'one' })));
    expect(await live(page)).toBe(0);
  });

  test('a Feed visited again and again leaves nothing from the earlier visits', async ({
    page,
  }) => {
    await expect(page.locator('.shot')).toHaveCount(10);
    const once = await live(page);
    for (let visit = 0; visit < 3; visit++) {
      await page.getByRole('link', { name: 'Boards' }).click();
      await expect(page.locator('#dock .views')).toHaveCount(0);
      await page.getByRole('link', { name: 'Feed', exact: true }).click();
      await expect(page.locator('.shot')).toHaveCount(10);
    }
    expect(await live(page)).toBe(once);
  });
});
