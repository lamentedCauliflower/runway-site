// `prefers-reduced-motion: reduce` calms the long exposure, the loading
// timer's count, the photographs coming up, and the dock, on every page.

import { expect, test } from '@playwright/test';
import { drawn, newUser, pagesOfTheSite, signedIn, visitorPages } from './support.js';

/** @typedef {import('@playwright/test').Page} Page */

/**
 * What still moves on the page: elements with a running animation or a
 * transition that takes time.
 *
 * @param {Page} page
 */
function moving(page) {
  return page.evaluate(() => {
    /** @type {string[]} */
    const found = [];
    for (const element of document.querySelectorAll('body *, body')) {
      const style = getComputedStyle(element);
      const animated = style.animationName !== 'none' && style.animationDuration !== '0s';
      const eased = style.transitionDuration.split(', ').some((d) => d !== '0s');
      if (animated || eased) {
        found.push(
          `${element.tagName}.${element.className} ${style.animationName} ${style.transitionDuration}`,
        );
      }
    }
    return found;
  });
}

test.describe('reduced motion', () => {
  test('the long exposure on a Collection is calmed, and the page has nothing else that moves', async ({
    page,
    request,
  }) => {
    await signedIn(page, await newUser(request));
    const feed = await (
      await page.request.get('/api/images', { params: { order: 'newest' } })
    ).json();
    const collection = feed.items[0].collection.id;

    // Without the preference the exposure develops.
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(`/collections/${collection}`);
    const stack = page.locator('.exposure .stack');
    await expect(stack).toBeVisible();
    expect(await stack.evaluate((n) => getComputedStyle(n).animationName)).toBe('expose');

    // With it, nothing animates on any page.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await stack.evaluate((n) => getComputedStyle(n).animationName)).toBe('none');
    for (const entry of await pagesOfTheSite(page)) {
      const { name, path } = entry;
      await page.goto(path);
      await drawn(page, entry);
      expect(await moving(page), `${name} (${path})`).toEqual([]);
      expect(
        await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior),
        `${name} (${path}): scrolling`,
      ).toBe('auto');
    }
  });

  test('the pages of a visitor have nothing that moves either', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const { name, path } of visitorPages) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      expect(await moving(page), `${name} (${path})`).toEqual([]);
      expect(
        await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior),
        `${name} (${path}): scrolling`,
      ).toBe('auto');
    }
  });

  /**
   * Holds every image request until `release()`, and notes any photograph that
   * is given the class `in`, by which the page fades it up.
   *
   * @param {Page} page
   */
  async function holdImages(page) {
    await page.addInitScript(() => {
      Object.assign(window, { faded: false });
      new MutationObserver((changes) => {
        for (const { target } of changes) {
          if (target instanceof HTMLImageElement && target.classList.contains('in')) {
            Object.assign(window, { faded: true });
          }
        }
      }).observe(document, { attributes: true, attributeFilter: ['class'], subtree: true });
    });
    /** @type {() => void} */
    let release = () => {};
    const gate = new Promise((resolve) => {
      release = () => resolve(undefined);
    });
    await page.route('**/*', async (route) => {
      if (route.request().resourceType() !== 'image') return route.fallback();
      await gate;
      return route.continue();
    });
    return release;
  }

  /** A photograph of the Grid has arrived. @param {Page} page */
  async function arrived(page) {
    await expect
      .poll(() =>
        page.locator('.shot img').evaluateAll((nodes) =>
          nodes.some((n) => {
            const img = /** @type {HTMLImageElement} */ (n);
            return img.complete && img.naturalWidth > 0;
          }),
        ),
      )
      .toBe(true);
    // The load handler has run.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  }

  test('photographs coming in fade up', async ({ page, request }) => {
    await signedIn(page, await newUser(request));

    // Without the preference, the photographs that arrive come up.
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const release = await holdImages(page);
    await page.goto('/');
    await expect(page.locator('.shot img').first()).toBeAttached();
    release();
    await expect.poll(() => page.evaluate(() => Reflect.get(window, 'faded'))).toBe(true);
  });

  test('photographs coming in do not fade up under reduced motion, and the dock does not move', async ({
    page,
    request,
  }) => {
    await signedIn(page, await newUser(request));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const release = await holdImages(page);
    await page.goto('/');
    // The requests are held, and the photographs are in the page.
    await expect(page.locator('.shot img').first()).toBeAttached();
    release();
    await arrived(page);
    expect(await page.evaluate(() => Reflect.get(window, 'faded'))).toBe(false);
    expect(await page.locator('img.in').count()).toBe(0);
    expect(
      await page.locator('#dock, #dock *').evaluateAll(
        (nodes) =>
          nodes.filter(
            (n) =>
              getComputedStyle(n).animationName !== 'none' ||
              getComputedStyle(n)
                .transitionDuration.split(', ')
                .some((d) => d !== '0s'),
          ).length,
      ),
    ).toBe(0);
  });

  test('the loading timer counts in whole seconds, once a second, and otherwise in tenths', async ({
    page,
    request,
  }) => {
    await signedIn(page, await newUser(request));
    // The catalogue is slow to answer the Feed.
    await page.route(/\/api\/images(\?|$)/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      await route.continue();
    });

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/?order=newest');
    const seconds = page.locator('.timer .s');
    await expect(seconds).toHaveText(/^\d+ s$/);
    await expect(seconds).toHaveText(/^[12] s$/);
    // It stays loading, and the words of the timer say so.
    await expect(page.locator('.timer')).toContainText('Loading');
    await expect(page.locator('.shot').first()).toBeVisible();

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.reload();
    // The count ticks in tenths: a reading past the first second, not the initial 0.0.
    await expect(page.locator('.timer .s').first()).toHaveText(/^[1-9]\.\d s$/);
  });
});
