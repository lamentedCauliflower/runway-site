// Every page at 360 × 800 by touch: nothing runs off the side, every control
// can be tapped, and the interactions work without a pointer's hover. The
// `phone` project in `playwright.config.js` runs this file alone.

import { expect, test } from '@playwright/test';
import { newUser, signedIn } from './support.js';

/** @typedef {import('@playwright/test').Page} Page */

/** Nothing is wider than the phone: the page does not scroll sideways. @param {Page} page @param {string} where */
async function expectFits(page, where) {
  const widest = await page.evaluate(() => {
    let right = document.documentElement.scrollWidth;
    for (const element of document.querySelectorAll('#page *, #dock, #dock *')) {
      // Text on a path is drawn inside its SVG, which clips it.
      if (element.closest('[hidden], .sr, svg')) continue;
      const box = element.getBoundingClientRect();
      if (box.width > 0) right = Math.max(right, box.right);
    }
    return Math.ceil(right);
  });
  expect(widest, `${where} is 360 px wide at most`).toBeLessThanOrEqual(360);
}

/** Every control that shows is a target a finger can hit: 24 px each way at least. @param {Page} page @param {string} where */
async function expectTargets(page, where) {
  const small = await page.evaluate(() => {
    /** @type {string[]} */
    const found = [];
    for (const element of document.querySelectorAll(
      'button, input:not([type=hidden]), select, textarea, a[href]',
    )) {
      if (element.closest('[hidden], .sr, dialog:not([open])')) continue;
      if (element.matches('a') && getComputedStyle(element).display === 'inline') continue;
      if (element.closest('.sentence, .narrow')) continue;
      const box = element.getBoundingClientRect();
      if (box.width === 0 && box.height === 0) continue;
      if (box.width < 24 || box.height < 24) {
        found.push(`${element.tagName} "${(element.textContent ?? '').trim().slice(0, 20)}"`);
      }
    }
    return found;
  });
  expect(small, `${where}: small targets`).toEqual([]);
}

/** The dock does not cover the page's last words: the page ends above it. @param {Page} page @param {string} where */
async function expectDockClear(page, where) {
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  const dock = await page.locator('#dock').boundingBox();
  const last = await page.evaluate(() => {
    const main = document.querySelector('#page');
    let bottom = 0;
    let who = '';
    for (const e of main?.querySelectorAll('*') ?? []) {
      // What is drawn: words and pictures, not the boxes that hold them and their padding.
      if (e.children.length > 0 || (!(e.textContent ?? '').trim() && !e.matches('img'))) continue;
      if (e.closest('.sr, [hidden], svg')) continue;
      const b = e.getBoundingClientRect();
      if (b.height > 0 && b.width > 0 && b.bottom > bottom) {
        bottom = b.bottom;
        who = `${e.tagName}.${e.className}`;
      }
    }
    return { bottom, who };
  });
  expect(dock).not.toBeNull();
  expect(
    last.bottom,
    `${where}: the end of the page (${last.who}) is above the dock`,
  ).toBeLessThanOrEqual((dock?.y ?? 0) + 1);
}

test.describe('on a phone, 360 px wide, by touch', () => {
  test('the pages of a visitor fit and can be used by touch', async ({ page }) => {
    for (const path of ['/sign-in', '/sign-up', '/reset-password', '/verify-email#token=nope']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expectFits(page, path);
      await expectTargets(page, path);
    }
    await page.goto('/sign-in');
    await page
      .getByRole('link', { name: /Sign up|Make an account|Create/i })
      .first()
      .tap();
    await expect(page).toHaveURL('/sign-up');
    await page.screenshot({ path: 'test-results/phone-sign-up.png', fullPage: true });
  });

  test('every page of a User fits, with its controls to hand', async ({ page, request }) => {
    await signedIn(page, await newUser(request));
    const feed = await (
      await page.request.get('/api/images', { params: { order: 'newest' } })
    ).json();
    const image = feed.items[0];
    const board = await (
      await page.request.post('/api/boards', { data: { name: 'Tailoring' } })
    ).json();
    expect((await page.request.put(`/api/boards/${board.id}/saves/${image.id}`)).status()).toBe(
      204,
    );
    expect((await page.request.put(`/api/images/${image.id}/like`)).status()).toBeLessThan(300);
    const pages = [
      ['feed', '/'],
      ['feed newest', '/?order=newest'],
      ['designers', '/designers'],
      ['designer', `/designers/${image.collection.designer.id}`],
      ['collection', `/collections/${image.collection.id}`],
      ['image', `/images/${image.id}`],
      ['likes', '/likes'],
      ['boards', '/boards'],
      ['board', `/boards/${board.id}`],
      ['account', '/account'],
      ['not found', '/nowhere'],
    ];
    for (const [name, path] of pages) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      await expect(page.locator('.timer')).toHaveCount(0);
      await expectFits(page, name);
      await expectTargets(page, name);
      await expectDockClear(page, name);
      await page.screenshot({ path: `test-results/phone-${name.replace(' ', '-')}.png` });
    }
  });

  test('the Feed by touch: filters, views, Like, Save, an Image, and sign out', async ({
    page,
    request,
  }) => {
    await signedIn(page, await newUser(request));
    await expect(page.locator('.shot').first()).toBeVisible();

    // A phrase of the sentence opens its choices; a tap on a choice makes it.
    const line = page.getByRole('group', { name: 'Order and filters' });
    await line.getByRole('button', { name: 'Category' }).tap();
    const panel = page.getByRole('dialog', { name: 'Category' });
    await expect(panel).toBeVisible();
    const box = await panel.boundingBox();
    expect(box?.width).toBeLessThanOrEqual(360);
    await expectTargets(page, 'the Category panel');
    await panel.getByRole('button', { name: 'Ready-to-Wear' }).tap();
    await expect(page).toHaveURL(/category=ready_to_wear/);
    await expect(page.locator('.shot').first()).toBeVisible();
    await expectFits(page, 'the filtered Feed');

    // Both views, both fitting.
    await page.getByRole('button', { name: 'One at a time' }).tap();
    await expect(page.getByRole('button', { name: 'One at a time' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.locator('.frame').first()).toBeVisible();
    await expectFits(page, 'One at a time');
    await page.getByRole('button', { name: 'Grid' }).tap();
    await expect(page.locator('.shot').first()).toBeVisible();

    // Like and Save are on the item without a hover to bring them up.
    const shot = page.locator('.shot').first();
    await shot.locator('.like').tap();
    await expect(shot.locator('.like')).toHaveAttribute('aria-pressed', 'true');
    await shot.locator('.save').tap();
    const saving = page.getByRole('dialog', { name: 'Save to Boards' });
    await expect(saving).toBeVisible();
    await expectFits(page, 'the Save panel');
    await expectTargets(page, 'the Save panel');
    await saving.getByLabel('A new Board').fill('Evening');
    await saving.getByRole('button', { name: 'Make it and Save' }).tap();
    await expect(saving.getByRole('button', { name: 'Evening', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.keyboard.press('Escape');
    await expect(saving).toHaveCount(0);

    // Open the Image by tapping its picture.
    const id = await shot.getAttribute('data-id');
    await shot.locator('a.pic').tap();
    await expect(page).toHaveURL(`/images/${id}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.goBack();
    await expect(page.locator('.shot').first()).toBeVisible();

    await page.getByRole('button', { name: 'Sign out' }).tap();
    await expect(page).toHaveURL('/sign-in');
  });
});
