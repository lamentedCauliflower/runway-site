// The Feed in the Grid, as a User sees it: the real stack answers, and where it
// cannot fail or page on demand the test answers for it.

import { expect, test } from '@playwright/test';
import { newUser, signedIn } from './support.js';

/** The catalogue's own error body. @param {string} code */
const error = (code) => ({ error: { code, message: code } });

/**
 * A Feed that the sample catalogue's one page is cut into: pages of `size`, each
 * with a cursor to the next, and a short empty page in the middle. The real
 * answer is fetched once, so the Images are the catalogue's own.
 *
 * @param {import('@playwright/test').Page} page
 * @param {number} size
 * @returns {Promise<URL[]>} The requests, as they came, filling as the test runs.
 */
async function paged(page, size) {
  /** @type {URL[]} */
  const requests = [];
  /** @type {unknown[] | undefined} */
  let all;
  await page.route(/\/api\/images(\?|$)/, async (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    if (!all) {
      const real = await route.fetch();
      all = (await real.json()).items;
    }
    const items = /** @type {unknown[]} */ (all);
    const cursor = url.searchParams.get('cursor');
    if (cursor === 'empty') {
      return route.fulfill({ json: { items: [], next_cursor: `at-${size}` } });
    }
    const from = cursor ? Number(cursor.replace('at-', '')) : 0;
    const next = from + size;
    const chunk = items.slice(from, next);
    // The page after the first one is short: it holds nothing, and goes on.
    if (from === 0) return route.fulfill({ json: { items: chunk, next_cursor: 'empty' } });
    return route.fulfill({
      json: { items: chunk, next_cursor: next < items.length ? `at-${next}` : null },
    });
  });
  return requests;
}

test.describe('the Feed', () => {
  test.beforeEach(async ({ page, request }) => {
    await signedIn(page, await newUser(request));
  });

  test('opens on the Grid, every item linking to its Image, Designer and Collection', async ({
    page,
  }) => {
    await expect(page).toHaveURL('/');
    await expect(page.getByRole('heading', { name: 'The Feed' })).toBeAttached();
    const shots = page.locator('.shot');
    // The sample catalogue has 10 runway Images, which the Feed shows by default.
    await expect(shots).toHaveCount(10);
    await expect(page.getByText('That’s every Image that fits.')).toBeVisible();

    const first = shots.first();
    const alt = await first.locator('img').getAttribute('alt');
    expect(alt).toMatch(/^.+, .+ \d{4}, Look \d+$/);
    await expect(first.locator('a.pic')).toHaveAttribute('href', /^\/images\/\d+$/);
    await expect(first.locator('.who a')).toHaveAttribute('href', /^\/designers\/\d+$/);
    await expect(first.locator('.when a')).toHaveAttribute('href', /^\/collections\/\d+$/);
    expect(alt?.startsWith(`${await first.locator('.who a').textContent()}, `)).toBe(true);
  });

  test('reserves each Image’s space before its bytes arrive, and nothing moves after', async ({
    page,
  }) => {
    /** @type {(() => void)[]} */
    const held = [];
    let hold = true;
    await page.route(/\/v1\/renditions\//, (route) => {
      if (!hold) return route.continue();
      held.push(() => route.continue());
    });
    await page.goto('/');
    await expect(page.locator('.shot')).toHaveCount(10);

    const boxes = async () =>
      page.locator('.shot').evaluateAll((nodes) =>
        nodes.map((node) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return { x, y, width, height, picture: node.querySelector('a.pic')?.clientHeight };
        }),
      );
    const before = await boxes();
    for (const box of before) expect(box.height).toBeGreaterThan(50);
    // Each picture has its Image's own aspect ratio.
    const ratios = await page
      .locator('.shot img')
      .evaluateAll((nodes) =>
        nodes.map(
          (node) => Number(node.getAttribute('height')) / Number(node.getAttribute('width')),
        ),
      );
    before.forEach((box, i) => {
      expect((box.picture ?? 0) / box.width).toBeCloseTo(ratios[i], 1);
    });

    hold = false;
    for (const release of held) release();
    await expect
      .poll(() =>
        page
          .locator('.shot img')
          .evaluateAll((n) => n.every((i) => i instanceof HTMLImageElement && i.complete)),
      )
      .toBe(true);
    expect(await boxes()).toEqual(before);
  });

  test('pages by next_cursor with the filters sent again, through a short page, to the end', async ({
    page,
  }) => {
    const requests = await paged(page, 4);
    await page.goto('/?kind=all&order=newest');
    await expect(page.locator('.shot')).toHaveCount(20, { timeout: 30_000 });
    await expect(page.getByText('That’s every Image that fits.')).toBeVisible();

    const cursors = requests.map((url) => url.searchParams.get('cursor'));
    expect(cursors).toEqual([null, 'empty', 'at-4', 'at-8', 'at-12', 'at-16']);
    for (const url of requests) {
      expect(url.searchParams.get('kind')).toBe('all');
      expect(url.searchParams.get('order')).toBe('newest');
      expect(url.searchParams.has('designer')).toBe(false);
    }
  });

  test('loads the next page only as the User nears the end', async ({ page }) => {
    // Three pages of 25, made of the sample's Images, so the Grid is far taller than the screen.
    /** @type {string[]} */
    const cursors = [];
    await page.route(/\/api\/images(\?|$)/, async (route) => {
      const url = new URL(route.request().url());
      const cursor = url.searchParams.get('cursor');
      url.searchParams.delete('cursor');
      cursors.push(cursor ?? '');
      const real = (await (await route.fetch({ url: url.href })).json()).items;
      const items = Array.from({ length: 25 }, (_, i) => real[i % real.length]);
      const next = { '': 'p2', p2: 'p3' }[cursor ?? ''] ?? null;
      await route.fulfill({ json: { items, next_cursor: next } });
    });
    await page.setViewportSize({ width: 360, height: 640 });
    await page.goto('/');
    await expect(page.locator('.shot')).toHaveCount(25);
    await page.waitForTimeout(1000);
    expect(cursors).toEqual(['']);

    // Scrolling down brings the next pages, to the end.
    await expect
      .poll(
        async () => {
          await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
          return page.locator('.shot').count();
        },
        { timeout: 30_000 },
      )
      .toBe(75);
    await expect(page.getByText('That’s every Image that fits.')).toBeVisible();
    expect(cursors).toEqual(['', 'p2', 'p3']);
  });

  test('counts its seconds while it loads, in whole seconds under reduced motion', async ({
    page,
  }) => {
    await page.route(/\/api\/images(\?|$)/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      await route.continue();
    });
    await page.goto('/');
    const seconds = page.locator('.timer .s');
    await expect(page.locator('.timer')).toContainText('Loading');
    await expect(seconds).toHaveText(/^[1-9]\.\d s$/);
    await expect(page.locator('.shot')).toHaveCount(10, { timeout: 20_000 });
    await expect(page.locator('.timer')).toHaveCount(0);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await expect(seconds).toHaveText(/^[0-2] s$/);
    await expect(seconds).toHaveText(/^[1-2] s$/);
    await expect(page.locator('.shot')).toHaveCount(10, { timeout: 20_000 });
    await expect(page.locator('img.in')).toHaveCount(0);
  });

  for (const [status, code, says] of /** @type {const} */ ([
    [502, 'catalogue_failure', 'The catalogue isn’t answering right now.'],
    [504, 'catalogue_timeout', 'The catalogue took too long to answer.'],
    [500, 'internal', 'Something went wrong on the site.'],
  ])) {
    test(`a ${status} says so, and Try again works`, async ({ page }) => {
      await page.route(/\/api\/images(\?|$)/, (route) =>
        route.fulfill({ status, json: error(code) }),
      );
      await page.goto('/');
      await expect(page.getByText(says)).toBeVisible();
      await expect(page.locator('.shot')).toHaveCount(0);

      await page.unroute(/\/api\/images(\?|$)/);
      await page.getByRole('button', { name: 'Try again' }).click();
      await expect(page.locator('.shot')).toHaveCount(10);
      await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
    });
  }

  test('a page that fails after the first keeps the Images and offers Try again', async ({
    page,
  }) => {
    await paged(page, 4);
    await page.route(/\/api\/images\?.*cursor=at-8/, (route) =>
      route.fulfill({ status: 502, json: error('catalogue_failure') }),
    );
    await page.goto('/?kind=all');
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.shot')).toHaveCount(8);

    await page.unroute(/\/api\/images\?.*cursor=at-8/);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.locator('.shot')).toHaveCount(20, { timeout: 30_000 });
  });

  test('no answer at all shows Try again, which works', async ({ page }) => {
    await page.route(/\/api\/images(\?|$)/, (route) => route.abort());
    await page.goto('/');
    await expect(page.getByText('The site didn’t answer.')).toBeVisible();

    await page.unroute(/\/api\/images(\?|$)/);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.locator('.shot')).toHaveCount(10);
  });

  test('an answer whose Image has no Image Collection id is not drawn as a Feed', async ({
    page,
  }) => {
    await page.route(/\/api\/images(\?|$)/, async (route) => {
      const real = await route.fetch();
      const body = await real.json();
      for (const item of body.items) delete item.image_collection.id;
      return route.fulfill({ json: body });
    });
    await page.goto('/');
    await expect(page.getByText('Something went wrong on the site.')).toBeVisible();
    await expect(page.locator('.shot')).toHaveCount(0);
  });

  for (const [field, value] of /** @type {const} */ ([
    ['category', 7],
    ['gender', ['women']],
    ['city', 'Paris'],
    ['city', { name: 3 }],
  ])) {
    test(`an answer whose Collection has a malformed ${field} (${JSON.stringify(value)}) is not drawn as a Feed`, async ({
      page,
    }) => {
      await page.route(/\/api\/images(\?|$)/, async (route) => {
        const body = await (await route.fetch()).json();
        body.items[0].collection[field] = value;
        return route.fulfill({ json: body });
      });
      await page.goto('/');
      await expect(page.getByText('Something went wrong on the site.')).toBeVisible();
      await expect(page.locator('.shot')).toHaveCount(0);
    });
  }

  test('a link the site cannot read says so and offers the Feed without it', async ({ page }) => {
    await page.goto('/?designer=not-a-number');
    await expect(page.getByText('This link is wrong')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);

    await page.getByRole('link', { name: 'Open the Feed without it' }).click();
    await expect(page).toHaveURL('/');
    await expect(page.locator('.shot')).toHaveCount(10);
  });

  test('a bad cursor offers the list from its start', async ({ page }) => {
    await paged(page, 4);
    await page.route(/\/api\/images\?.*cursor=at-4/, (route) =>
      route.fulfill({ status: 400, json: error('invalid_cursor') }),
    );
    await page.goto('/?kind=all');
    await expect(page.getByText('This link is wrong')).toBeVisible({ timeout: 30_000 });

    await page.unroute(/\/api\/images\?.*cursor=at-4/);
    await page.getByRole('button', { name: 'Start the list again' }).click();
    await expect(page.locator('.shot')).toHaveCount(20, { timeout: 30_000 });
  });

  test('an empty Feed says nothing fits', async ({ page }) => {
    await page.route(/\/api\/images(\?|$)/, (route) =>
      route.fulfill({ json: { items: [], next_cursor: null } }),
    );
    await page.goto('/?designer=999999');
    await expect(page.getByText('Nothing fits', { exact: false }).first()).toBeAttached();
    await expect(page.getByText('No Image fits every filter')).toBeVisible();
    await expect(page.locator('.shot')).toHaveCount(0);
  });

  test('the Grid at 360 px is two columns that fit the screen', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto('/?kind=all');
    await expect(page.locator('.shot')).toHaveCount(20);
    const boxes = await page.locator('.shot').evaluateAll((nodes) =>
      nodes.map((node) => {
        const { left, right, top, bottom } = node.getBoundingClientRect();
        return { left, right, top, bottom };
      }),
    );
    expect(new Set(boxes.map((box) => Math.round(box.left))).size).toBe(2);
    for (const box of boxes) {
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(360);
    }
    // No two Images overlap.
    boxes.forEach((a, i) => {
      for (const b of boxes.slice(i + 1)) {
        const apart =
          a.right <= b.left + 0.5 ||
          b.right <= a.left + 0.5 ||
          a.bottom <= b.top + 0.5 ||
          b.bottom <= a.top + 0.5;
        expect(apart).toBe(true);
      }
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await expect(page.locator('.tail .end')).toBeVisible();
  });

  test('Tab goes through each Image, its Designer, its Collection, its Like and its Save, with a visible focus', async ({
    page,
  }) => {
    await expect(page.locator('.shot')).toHaveCount(10);
    const first = page.locator('.shot').first();
    await page.locator('main').focus();
    await page.keyboard.press('Tab');
    await expect(first.locator('a.pic')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(first.locator('.who a')).toBeFocused();
    await expect(first.locator('.over')).toHaveCSS('opacity', '1');
    await page.keyboard.press('Tab');
    await expect(first.locator('.when a')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(first.locator('.like')).toBeFocused();
    await expect(first.locator('.like')).toHaveCSS('outline-style', 'solid');
    await page.keyboard.press('Tab');
    await expect(first.locator('.save')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('.shot').nth(1).locator('a.pic')).toBeFocused();
    await expect(page.locator('.shot').nth(1).locator('a.pic')).toHaveCSS('outline-style', 'solid');
  });
});
