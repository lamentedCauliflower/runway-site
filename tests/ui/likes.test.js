// Like and un-Like from every list of Images, the marks agreeing across pages,
// and My Likes: newest first, an un-Liked Image leaving with an undo that puts
// it back in its place, and Hidden Images skipped.

import { expect, test } from '@playwright/test';
import { newUser, setImageHidden, signedIn } from './support.js';

/** @typedef {import('@playwright/test').Page} Page */

/**
 * The first Images the Feed gives, as their ids, newest Season first.
 *
 * @param {Page} page
 * @param {Record<string, string>} [params]
 * @returns {Promise<{ id: number, image_collection: { kind: string } }[]>}
 */
async function feed(page, params = { order: 'newest' }) {
  const response = await page.request.get('/api/images', { params });
  return (await response.json()).items;
}

/**
 * Likes Images through the API, one after the other, so their Likes have an order.
 *
 * @param {Page} page
 * @param {number[]} ids
 */
async function likeThrough(page, ids) {
  for (const id of ids) {
    expect((await page.request.put(`/api/images/${id}/like`)).status()).toBe(204);
  }
}

/** @param {Page} page */
const likedIds = async (page) =>
  /** @type {{ id: number }[]} */ ((await (await page.request.get('/api/likes')).json()).items).map(
    (image) => image.id,
  );

/** The ids of the Images in the list, in the order they were drawn. @param {Page} page */
const listed = (page) =>
  page
    .locator('.items > [data-id]')
    .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-id')));

/**
 * Clicks an item's Like button the way a pointer does: over the item first, which brings its words up.
 *
 * @param {import('@playwright/test').Locator} item
 */
async function pressLike(item) {
  await item.hover();
  await item.locator('.like').click();
}

const status = (/** @type {Page} */ page) => page.locator('#dock .status');
const oneAtATime = (/** @type {Page} */ page) =>
  page.getByRole('button', { name: 'One at a time' });

test.describe('Like and un-Like', () => {
  test.beforeEach(async ({ page, request }) => {
    await signedIn(page, await newUser(request), '/?order=newest');
    await expect(page.locator('.shot').first()).toBeVisible();
  });

  test('on the Grid, by pointer and by keyboard, with a pressed state', async ({ page }) => {
    const shot = page.locator('.shot').first();
    const id = await shot.getAttribute('data-id');
    const like = shot.locator('.like');
    await expect(like).toHaveAttribute('aria-pressed', 'false');

    await pressLike(shot);
    await expect(like).toHaveAttribute('aria-pressed', 'true');
    await expect(like).toHaveText('Liked');
    await expect(shot.locator('.marks')).toHaveText('Liked');
    await expect.poll(() => likedIds(page)).toEqual([Number(id)]);

    // The keyboard reaches the button and Enter un-Likes.
    await like.focus();
    await expect(like).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(like).toHaveAttribute('aria-pressed', 'false');
    await expect(shot.locator('.marks')).toBeHidden();
    await expect.poll(() => likedIds(page)).toEqual([]);

    await page.keyboard.press('Space');
    await expect(like).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => likedIds(page)).toEqual([Number(id)]);
  });

  test('one at a time, by pointer and by keyboard', async ({ page }) => {
    await oneAtATime(page).click();
    const frame = page.locator('.frame').first();
    const id = await frame.getAttribute('data-id');
    const like = frame.locator('.like');
    await pressLike(frame);
    await expect(like).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => likedIds(page)).toEqual([Number(id)]);

    await like.focus();
    await page.keyboard.press('Enter');
    await expect(like).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => likedIds(page)).toEqual([]);
  });

  test('a failing Like is rolled back, and the dock says so', async ({ page }) => {
    await page.route('**/api/images/*/like', (route) =>
      route.fulfill({
        status: 500,
        json: { error: { code: 'internal', message: 'it broke' } },
      }),
    );
    const shot = page.locator('.shot').first();
    const like = shot.locator('.like');
    await pressLike(shot);
    await expect(status(page)).toContainText('isn’t Liked');
    await expect(status(page)).toContainText('Something went wrong on the site.');
    await expect(like).toHaveAttribute('aria-pressed', 'false');
    await expect(shot.locator('.marks')).toBeHidden();
    expect(await likedIds(page)).toEqual([]);
  });

  test('two quick toggles that both fail leave the mark as the API has it', async ({ page }) => {
    /** @type {(() => void)[]} */
    const held = [];
    await page.route('**/api/images/*/like', async (route) => {
      await new Promise((resolve) => held.push(() => resolve(undefined)));
      await route.fulfill({
        status: 500,
        json: { error: { code: 'internal', message: 'it broke' } },
      });
    });
    const shot = page.locator('.shot').first();
    const like = shot.locator('.like');
    await shot.hover();
    await like.click();
    await expect(like).toHaveAttribute('aria-pressed', 'true');
    await like.click();
    await expect(like).toHaveAttribute('aria-pressed', 'false');
    // Both calls are answered with a failure, one after the other.
    await expect.poll(() => held.length).toBe(1);
    held[0]();
    await expect.poll(() => held.length).toBe(2);
    held[1]();
    await expect(status(page)).toContainText('isn’t un-Liked');
    await expect(like).toHaveAttribute('aria-pressed', 'false');
    await expect(shot.locator('.marks')).toBeHidden();
    expect(await likedIds(page)).toEqual([]);
  });

  test('a failing un-Like is rolled back too', async ({ page }) => {
    const shot = page.locator('.shot').first();
    const like = shot.locator('.like');
    await pressLike(shot);
    await expect(like).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => likedIds(page)).toHaveLength(1);
    await page.route('**/api/images/*/like', (route) => route.abort());
    await pressLike(shot);
    await expect(status(page)).toContainText('isn’t un-Liked');
    await expect(like).toHaveAttribute('aria-pressed', 'true');
  });

  test('a mark changed in one place is the same everywhere after', async ({ page }) => {
    const shot = page.locator('.shot').first();
    const id = await shot.getAttribute('data-id');
    await pressLike(shot);
    await expect(shot.locator('.like')).toHaveAttribute('aria-pressed', 'true');

    // The other view of the same list.
    await oneAtATime(page).click();
    await expect(page.locator(`.frame[data-id="${id}"] .like`)).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Another page: it is in My Likes.
    await page.getByRole('link', { name: 'Likes' }).click();
    await expect(page).toHaveURL('/likes');
    const there = page.locator(`.frame[data-id="${id}"] .like`);
    await expect(there).toHaveAttribute('aria-pressed', 'true');
    await there.click();
    await expect(there).toHaveCount(0);

    // Back: the Feed shows the Image as un-Liked.
    await page.goBack();
    await expect(page).toHaveURL('/?order=newest');
    await expect(page.locator(`.frame[data-id="${id}"] .like`)).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await page.goForward();
    await expect(page).toHaveURL('/likes');
    await page.goBack();
    await page.getByRole('button', { name: 'Grid', exact: true }).click();
    await expect(page.locator(`.shot[data-id="${id}"] .like`)).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });
});

test.describe('My Likes', () => {
  test('says so when there is nothing Liked yet', async ({ page, request }) => {
    await signedIn(page, await newUser(request), '/likes');
    await expect(page.getByRole('heading', { name: 'Likes' })).toBeVisible();
    await expect(page.locator('.empty')).toContainText('Nothing Liked yet');
    await expect(page.locator('.empty')).toContainText('newest first');
  });

  for (const view of ['Grid', 'One at a time']) {
    test(`lists the newest Like first, and an un-Liked Image leaves and comes back in its place (${view})`, async ({
      page,
      request,
    }) => {
      await signedIn(page, await newUser(request), '/?order=newest');
      const [a, b, c] = (await feed(page)).slice(0, 3).map((image) => image.id);
      await likeThrough(page, [a, b, c]);

      await page.goto('/likes');
      if (view !== 'Grid') await oneAtATime(page).click();
      const item = view === 'Grid' ? '.shot' : '.frame';
      await expect(page.locator(item)).toHaveCount(3);
      expect(await listed(page)).toEqual([c, b, a].map(String));
      await expect(page.locator('.tail .end')).toHaveText('That’s every Like.');

      // Un-Like the middle one: it leaves, with an undo in the dock.
      await pressLike(page.locator(`${item}[data-id="${b}"]`));
      await expect(page.locator(item)).toHaveCount(2);
      expect(await listed(page)).toEqual([c, a].map(String));
      await expect(status(page)).toContainText('left your Likes');
      await expect.poll(() => likedIds(page)).toEqual([c, a]);

      // Undo puts it back where it was.
      await status(page).getByRole('button', { name: 'Like it again' }).click();
      await expect(page.locator(item)).toHaveCount(3);
      expect(await listed(page)).toEqual([c, b, a].map(String));
      // The undo goes once it has been used: pressing again would un-Like it.
      await expect(status(page).getByRole('button', { name: 'Like it again' })).toHaveCount(0);
      await expect(page.locator(`${item}[data-id="${b}"] .like`)).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      // The server has it as the newest Like now; the list keeps it where it was.
      await expect.poll(async () => (await likedIds(page)).sort()).toEqual([a, b, c].sort());
    });
  }

  test('an Image whose un-Like fails stays in the list', async ({ page, request }) => {
    await signedIn(page, await newUser(request), '/?order=newest');
    const [a, b] = (await feed(page)).slice(0, 2).map((image) => image.id);
    await likeThrough(page, [a, b]);
    await page.goto('/likes');
    await expect(page.locator('.shot')).toHaveCount(2);
    await page.route('**/api/images/*/like', (route) => route.abort());
    await pressLike(page.locator(`.shot[data-id="${b}"]`));
    await expect(status(page)).toContainText('isn’t un-Liked');
    await expect(page.locator('.shot')).toHaveCount(2);
    expect(await listed(page)).toEqual([b, a].map(String));
  });

  test('Back to My Likes draws the list again without an Image un-Liked since', async ({
    page,
    request,
  }) => {
    await signedIn(page, await newUser(request), '/?order=newest');
    const [a, b] = (await feed(page)).slice(0, 2).map((image) => image.id);
    await likeThrough(page, [a, b]);
    await page.goto('/likes');
    await expect(page.locator('.shot')).toHaveCount(2);

    await page.locator(`.shot[data-id="${b}"] a.pic`).click({ position: { x: 20, y: 20 } });
    await expect(page).toHaveURL(`/images/${b}`);
    await page.locator('.frame.big .like').click();
    await expect(page.locator('.frame.big .like')).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => likedIds(page)).toEqual([a]);

    await page.goBack();
    await expect(page).toHaveURL('/likes');
    await expect(page.locator('.shot')).toHaveCount(1);
    expect(await listed(page)).toEqual([String(a)]);
  });

  test('the list is empty again once the last Like leaves', async ({ page, request }) => {
    await signedIn(page, await newUser(request), '/?order=newest');
    const [a] = (await feed(page)).map((image) => image.id);
    await likeThrough(page, [a]);
    await page.goto('/likes');
    await pressLike(page.locator(`.shot[data-id="${a}"]`));
    await expect(page.locator('.empty')).toContainText('Nothing Liked yet');
  });

  test('skips a Hidden Image without an error', async ({ page, request }) => {
    await signedIn(page, await newUser(request), '/?order=newest');
    const items = await feed(page, { kind: 'all', order: 'newest' });
    // A Hidden Image the Feed's runway Images do not include, so no other test notices.
    const hidden = items.find((image) => image.image_collection.kind !== 'runway');
    if (!hidden) throw new Error('the sample catalogue has no Image outside the runway shows');
    const [a, b] = items.filter((image) => image !== hidden).map((image) => image.id);
    await likeThrough(page, [a, hidden.id, b]);

    await setImageHidden(request, hidden.id, true);
    try {
      await page.goto('/likes');
      await expect(page.locator('.shot')).toHaveCount(2);
      expect(await listed(page)).toEqual([b, a].map(String));
      await expect(page.locator('.fail')).toHaveCount(0);
      await expect(page.locator('.tail .end')).toBeVisible();
    } finally {
      await setImageHidden(request, hidden.id, false);
    }
  });
});

test.describe('Like on an Image’s page', () => {
  test('Likes and un-Likes by pointer and by keyboard, and says why it fails', async ({
    page,
    request,
  }) => {
    await signedIn(page, await newUser(request));
    const [image] = await feed(page);
    await page.goto(`/images/${image.id}`);
    const like = page.locator('.frame.big .like');
    await expect(like).toHaveAttribute('aria-pressed', 'false');

    await like.click();
    await expect(like).toHaveAttribute('aria-pressed', 'true');
    await expect(like).toHaveText('Liked');
    await expect.poll(() => likedIds(page)).toEqual([image.id]);

    await like.focus();
    await page.keyboard.press('Enter');
    await expect(like).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => likedIds(page)).toEqual([]);

    await page.route(`**/api/images/${image.id}/like`, (route) => route.fulfill({ status: 500 }));
    await like.click();
    await expect(status(page)).toContainText('isn’t Liked');
    await expect(like).toHaveAttribute('aria-pressed', 'false');
  });

  test('agrees with the Feed and My Likes, and after Back', async ({ page, request }) => {
    await signedIn(page, await newUser(request), '/?order=newest');
    const [image] = await feed(page);
    await page.goto(`/images/${image.id}`);
    const like = page.locator('.frame.big .like');
    await like.click();
    await expect(like).toHaveAttribute('aria-pressed', 'true');

    // Where the Image is in the rest of its show, it is Liked too.
    await expect(page.locator(`.items [data-id="${image.id}"] .like`).first()).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await page.goto('/likes');
    const item = page.locator(`.shot[data-id="${image.id}"]`);
    await expect(item.locator('.like')).toHaveAttribute('aria-pressed', 'true');
    await pressLike(item);
    await expect(item).toHaveCount(0);

    await page.goBack();
    await expect(page).toHaveURL(`/images/${image.id}`);
    await expect(page.locator('.frame.big .like')).toHaveAttribute('aria-pressed', 'false');
  });

  test('a Like in the show below shows on the big Image, and each click toggles once', async ({
    page,
    request,
  }) => {
    await signedIn(page, await newUser(request));
    const [image] = await feed(page);
    await page.goto(`/images/${image.id}`);
    const big = page.locator('.frame.big .like');
    const below = page.locator(`.images .shot[data-id="${image.id}"]`);
    await expect(below).toBeVisible();
    await pressLike(below);
    await expect(big).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => likedIds(page)).toEqual([image.id]);
  });
});
