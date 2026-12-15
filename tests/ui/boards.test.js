// My Boards and a Board: the Boards newest Saved to first with their counts and
// Covers, a Board's Saves in both views, a Hidden Save as a ghost with a note,
// rename, delete, removing a Save with an undo, a Board that is not the
// User's, and the Board page by keyboard and on a phone.

import { expect, test } from '@playwright/test';
import { newUser, setImageHidden, signedIn } from './support.js';

/** @typedef {import('@playwright/test').Page} Page */

/**
 * The first Images the Feed gives, newest Season first.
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
 * Makes Boards through the API, in order, and answers with their ids.
 *
 * @param {Page} page
 * @param {string[]} names
 * @returns {Promise<number[]>}
 */
async function makeBoards(page, names) {
  /** @type {number[]} */
  const ids = [];
  for (const name of names) {
    const response = await page.request.post('/api/boards', { data: { name } });
    expect(response.status()).toBe(201);
    ids.push((await response.json()).id);
  }
  return ids;
}

/**
 * Saves Images to a Board through the API, one after the other, so their Saves have an order.
 *
 * @param {Page} page
 * @param {number} board
 * @param {number[]} images
 */
async function saveThrough(page, board, images) {
  for (const image of images) {
    expect((await page.request.put(`/api/boards/${board}/saves/${image}`)).status()).toBe(204);
  }
}

/** The ids of a Board's Saves, as the API lists them. @param {Page} page @param {number} board */
async function savedIds(page, board) {
  const response = await page.request.get(`/api/boards/${board}/saves`);
  return /** @type {{ id: number }[]} */ ((await response.json()).items).map((image) => image.id);
}

/** The ids of the Images in the list, in the order they were drawn. @param {Page} page */
const listed = (page) =>
  page
    .locator('.items > [data-id]')
    .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-id')));

/**
 * Opens the Save panel from an item the way a pointer does: over the item first, which brings its words up.
 *
 * @param {import('@playwright/test').Locator} item
 */
async function pressSave(item) {
  await item.hover();
  await item.locator('.save').click();
}

const status = (/** @type {Page} */ page) => page.locator('#dock .status');
const oneAtATime = (/** @type {Page} */ page) =>
  page.getByRole('button', { name: 'One at a time' });
/**
 * An Image the Feed's runway Images do not include, so no other test notices it Hidden. Each test that
 * Hides one takes its own (Likes the first, a Board the second and third), since they run in parallel.
 *
 * @param {{ id: number, image_collection: { kind: string } }[]} items
 * @param {number} nth
 */
function outsideTheShows(items, nth) {
  const found = items.filter((image) => image.image_collection.kind !== 'runway')[nth];
  if (!found) throw new Error('the sample catalogue has too few Images outside the runway shows');
  return found;
}

const tiles = (/** @type {Page} */ page) => page.locator('.boards .tile');

test.describe('My Boards', () => {
  test('says so when there are no Boards, and makes one', async ({ page, request }) => {
    await signedIn(page, await newUser(request), '/boards');
    await expect(page.getByRole('heading', { name: 'Boards' })).toBeVisible();
    await expect(page.locator('.empty')).toContainText('No Boards yet');
    await expect(tiles(page)).toHaveCount(0);

    await page.getByLabel('A new Board').fill('Tailoring');
    await page.getByRole('button', { name: 'Make it' }).click();
    await expect(tiles(page)).toHaveCount(1);
    await expect(tiles(page).first()).toContainText('Tailoring');
    await expect(tiles(page).first()).toContainText('0 Saves');
    await expect(page.locator('.empty')).toHaveCount(0);
  });

  test('a taken name is refused at the field', async ({ page, request }) => {
    await signedIn(page, await newUser(request), '/boards');
    await makeBoards(page, ['Tailoring']);
    await page.reload();
    const field = page.getByLabel('A new Board');
    await field.fill('Tailoring');
    await page.getByRole('button', { name: 'Make it' }).click();
    await expect(page.locator('.new-board .msg')).toContainText('already have a Board');
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(field).toBeFocused();
    await expect(tiles(page)).toHaveCount(1);
  });

  test('lists the Board Saved to last first, with its count and Cover', async ({
    page,
    request,
  }) => {
    await signedIn(page, await newUser(request), '/boards');
    const [first, second, third] = (await feed(page)).slice(0, 3).map((image) => image.id);
    const [a, b] = await makeBoards(page, ['Colour', 'Tailoring', 'Knitwear']);
    await saveThrough(page, a, [first]);
    await saveThrough(page, b, [second, third]);

    await page.goto('/boards');
    // Tailoring was Saved to last; Knitwear holds nothing, so it comes last.
    await expect(tiles(page)).toHaveCount(3);
    await expect(tiles(page).locator('.name')).toHaveText(['Tailoring', 'Colour', 'Knitwear']);
    await expect(tiles(page).locator('.count')).toHaveText(['2 Saves', '1 Save', '0 Saves']);

    // The Cover is the newest Save.
    const boards = (await (await page.request.get('/api/boards')).json()).items;
    const cover = boards[0].cover.renditions.thumbnail.url;
    expect(boards[0].cover.id).toBe(third);
    await expect(tiles(page).first().locator('img')).toHaveAttribute('src', cover);
    await expect(tiles(page).last().locator('.thumb')).toContainText('No image to show');
    await expect(tiles(page).first()).toHaveAttribute('href', `/boards/${b}`);
  });
});

test.describe('A Board', () => {
  for (const view of ['Grid', 'One at a time']) {
    test(`lists its Saves newest first, with its name and count (${view})`, async ({
      page,
      request,
    }) => {
      await signedIn(page, await newUser(request), '/?order=newest');
      const [x, y, z] = (await feed(page)).slice(0, 3).map((image) => image.id);
      const [board] = await makeBoards(page, ['Tailoring']);
      await saveThrough(page, board, [x, y, z]);

      await page.goto(`/boards/${board}`);
      if (view !== 'Grid') await oneAtATime(page).click();
      const item = view === 'Grid' ? '.shot' : '.frame';
      await expect(page.locator(item)).toHaveCount(3);
      expect(await listed(page)).toEqual([z, y, x].map(String));
      await expect(page.locator('.board .sub')).toContainText('3 Saves');
      await expect(page.locator('.tail .end')).toHaveText('That’s every Save on this Board.');
      await expect(page).toHaveTitle(/^Tailoring · /);
    });
  }

  test('an empty Board says so', async ({ page, request }) => {
    await signedIn(page, await newUser(request), '/boards');
    const [board] = await makeBoards(page, ['Knitwear']);
    await page.goto(`/boards/${board}`);
    await expect(page.locator('.empty')).toContainText('An empty Board');
    await expect(page.locator('.empty')).toContainText('Save an Image to Knitwear');
    await expect(page.locator('.board .sub')).toContainText('0 Saves');
  });

  test('renaming an empty Board changes the name in its empty words too', async ({
    page,
    request,
  }) => {
    await signedIn(page, await newUser(request), '/boards');
    const [board] = await makeBoards(page, ['Tailoring']);
    await page.goto(`/boards/${board}`);
    await expect(page.locator('.empty')).toContainText('Save an Image to Tailoring');

    await page.getByRole('button', { name: 'Rename' }).click();
    const panel = page.getByRole('dialog', { name: 'Rename the Board' });
    await panel.getByLabel('Name').fill('Evening wear');
    await panel.getByRole('button', { name: 'Rename', exact: true }).click();
    await expect(panel).toHaveCount(0);
    await expect(page.locator('.empty')).toContainText('Save an Image to Evening wear');
    await expect(page.locator('.empty')).not.toContainText('Tailoring');
  });

  test('Back to a Board after Saving to it is not a false Hidden ghost', async ({
    page,
    request,
  }) => {
    await signedIn(page, await newUser(request), '/?order=newest');
    const [x, y, z] = (await feed(page)).slice(0, 3).map((image) => image.id);
    const [board] = await makeBoards(page, ['Tailoring']);
    await saveThrough(page, board, [x, z]);
    await page.goto(`/boards/${board}`);
    await expect(page.locator('.shot')).toHaveCount(2);

    // Open an Image from the Board, and Save another to the same Board meanwhile.
    await page.locator(`.shot[data-id="${x}"] .pic`).click();
    await expect(page).toHaveURL(`/images/${x}`);
    await saveThrough(page, board, [y]);

    await page.goBack();
    await expect(page).toHaveURL(`/boards/${board}`);
    await expect(page.locator('.board .sub')).toContainText('3 Saves');
    await expect(page.locator('.shot')).toHaveCount(3);
    await expect(page.locator('.ghost')).toHaveCount(0);
    await expect(page.locator('.tail')).not.toContainText('taken');
  });

  test('a Hidden Save is a ghost with a note, and the count still has it', async ({
    page,
    request,
  }) => {
    await signedIn(page, await newUser(request), '/?order=newest');
    const items = await feed(page, { kind: 'all', order: 'newest' });
    const hidden = outsideTheShows(items, 1);
    const [a, b] = items
      .filter((image) => image.image_collection.kind === 'runway')
      .map((image) => image.id);
    const [board] = await makeBoards(page, ['Tailoring']);
    await saveThrough(page, board, [a, hidden.id, b]);

    await setImageHidden(request, hidden.id, true);
    try {
      await page.goto('/boards');
      await expect(tiles(page).locator('.count')).toHaveText('3 Saves');

      await page.goto(`/boards/${board}`);
      await expect(page.locator('.shot')).toHaveCount(2);
      expect(await listed(page)).toEqual([b, a].map(String));
      await expect(page.locator('.board .sub')).toContainText('3 Saves');
      await expect(page.locator('.tail .end')).toContainText('One more Save is on this Board');
      await expect(page.locator('.items.grid > .ghost')).toHaveCount(1);
      await expect(page.locator('.fail')).toHaveCount(0);

      // The ghost follows the view.
      await oneAtATime(page).click();
      await expect(page.locator('.frame')).toHaveCount(2);
      await expect(page.locator('.items.one > .ghost')).toHaveCount(1);
    } finally {
      await setImageHidden(request, hidden.id, false);
    }
  });

  test('a Board whose every Save is Hidden says why it shows none', async ({ page, request }) => {
    await signedIn(page, await newUser(request), '/?order=newest');
    const hidden = outsideTheShows(await feed(page, { kind: 'all', order: 'newest' }), 2);
    const [board] = await makeBoards(page, ['Tailoring']);
    await saveThrough(page, board, [hidden.id]);

    await setImageHidden(request, hidden.id, true);
    try {
      await page.goto(`/boards/${board}`);
      await expect(page.locator('.tail .end')).toContainText('One more Save is on this Board');
      await expect(page.locator('.empty')).toHaveCount(0);
      await expect(page.locator('.ghost')).toHaveCount(1);
    } finally {
      await setImageHidden(request, hidden.id, false);
    }
  });

  test('renames the Board, and refuses a name already taken at the field', async ({
    page,
    request,
  }) => {
    await signedIn(page, await newUser(request), '/boards');
    const [board] = await makeBoards(page, ['Tailoring', 'Colour']);
    await page.goto(`/boards/${board}`);

    await page.getByRole('button', { name: 'Rename' }).click();
    const panel = page.getByRole('dialog', { name: 'Rename the Board' });
    const field = panel.getByLabel('Name');
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('Tailoring');

    await field.fill('Colour');
    await panel.getByRole('button', { name: 'Rename', exact: true }).click();
    await expect(panel.locator('.msg')).toContainText('already have a Board');
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByRole('heading', { name: 'Tailoring', exact: true })).toBeVisible();

    await field.fill('Evening wear');
    await panel.getByRole('button', { name: 'Rename', exact: true }).click();
    await expect(panel).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Evening wear' })).toBeVisible();
    await expect(page).toHaveTitle(/^Evening wear · /);
    const names = (await (await page.request.get('/api/boards')).json()).items.map(
      (/** @type {{ name: string }} */ b) => b.name,
    );
    expect(names).toContain('Evening wear');
    expect(names).not.toContain('Tailoring');

    await page.goto('/boards');
    await expect(tiles(page).locator('.name')).toContainText(['Evening wear']);
  });

  test('deletes the Board only after asking, and lands on My Boards', async ({ page, request }) => {
    await signedIn(page, await newUser(request), '/?order=newest');
    const [x, y] = (await feed(page)).slice(0, 2).map((image) => image.id);
    const [board, other] = await makeBoards(page, ['Tailoring', 'Colour']);
    await saveThrough(page, board, [x, y]);
    await page.goto(`/boards/${board}`);

    await page.getByRole('button', { name: 'Delete this Board' }).click();
    const sure = page.getByRole('dialog', { name: 'Delete Tailoring?' });
    await expect(sure).toContainText('Its 2 Saves go with it');
    await expect(sure).toContainText('can’t be undone');
    // The safe choice has the focus, and keeping it keeps the Board.
    await expect(sure.getByRole('button', { name: 'Keep it' })).toBeFocused();
    await sure.getByRole('button', { name: 'Keep it' }).click();
    await expect(sure).toHaveCount(0);
    expect((await page.request.get(`/api/boards/${board}/saves`)).status()).toBe(200);
    await expect(page).toHaveURL(`/boards/${board}`);

    await page.getByRole('button', { name: 'Delete this Board' }).click();
    await page
      .getByRole('dialog', { name: 'Delete Tailoring?' })
      .getByRole('button', { name: 'Delete it' })
      .click();
    await expect(page).toHaveURL('/boards');
    await expect(page.getByRole('heading', { name: 'Boards' })).toBeFocused();
    await expect(tiles(page)).toHaveCount(1);
    await expect(tiles(page).first()).toContainText('Colour');
    await expect(status(page)).toContainText('Tailoring is deleted.');
    expect((await page.request.get(`/api/boards/${board}/saves`)).status()).toBe(404);
    expect((await page.request.get(`/api/boards/${other}/saves`)).status()).toBe(200);
    // The Images are still there to Save again.
    expect((await page.request.get(`/api/images/${x}`)).status()).toBe(200);
  });

  test('a Save removed leaves the Board, and the undo in the dock puts it back', async ({
    page,
    request,
  }) => {
    await signedIn(page, await newUser(request), '/?order=newest');
    const [x, y, z] = (await feed(page)).slice(0, 3).map((image) => image.id);
    const [board] = await makeBoards(page, ['Tailoring']);
    await saveThrough(page, board, [x, y, z]);
    await page.goto(`/boards/${board}`);
    await expect(page.locator('.shot')).toHaveCount(3);

    await pressSave(page.locator(`.shot[data-id="${y}"]`));
    const panel = page.getByRole('dialog', { name: 'Save to Boards' });
    await panel.getByRole('button', { name: 'Tailoring', exact: true }).click();
    await panel.getByRole('button', { name: 'Done' }).click();

    await expect(page.locator('.shot')).toHaveCount(2);
    expect(await listed(page)).toEqual([z, x].map(String));
    await expect(page.locator('.board .sub')).toContainText('2 Saves');
    await expect(status(page)).toContainText('left Tailoring');
    await expect.poll(() => savedIds(page, board)).toEqual([z, x]);

    await status(page).getByRole('button', { name: 'Put it back' }).click();
    await expect(page.locator('.shot')).toHaveCount(3);
    expect(await listed(page)).toEqual([z, y, x].map(String));
    await expect(page.locator('.board .sub')).toContainText('3 Saves');
    await expect(status(page).getByRole('button', { name: 'Put it back' })).toHaveCount(0);
    await expect.poll(async () => (await savedIds(page, board)).sort()).toEqual([x, y, z].sort());
  });

  test('a Save whose removal fails stays on the Board', async ({ page, request }) => {
    await signedIn(page, await newUser(request), '/?order=newest');
    const [x, y] = (await feed(page)).slice(0, 2).map((image) => image.id);
    const [board] = await makeBoards(page, ['Tailoring']);
    await saveThrough(page, board, [x, y]);
    await page.goto(`/boards/${board}`);
    await expect(page.locator('.shot')).toHaveCount(2);

    await page.route('**/api/boards/*/saves/*', (route) => route.fulfill({ status: 502 }));
    await pressSave(page.locator(`.shot[data-id="${y}"]`));
    await page
      .getByRole('dialog', { name: 'Save to Boards' })
      .getByRole('button', { name: 'Tailoring', exact: true })
      .click();
    await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();

    await expect(page.locator('.shot')).toHaveCount(2);
    expect(await listed(page)).toEqual([y, x].map(String));
    await expect(page.locator('.board .sub')).toContainText('2 Saves');
  });

  test('another User’s Board, an unknown one and a deleted one are not found', async ({
    page,
    request,
  }) => {
    const owner = await newUser(request);
    await signedIn(page, owner, '/boards');
    const [mine, gone] = await makeBoards(page, ['Private', 'Short-lived']);
    expect((await page.request.delete(`/api/boards/${gone}`)).status()).toBe(204);

    // Another User is signed in the same browser.
    await page.getByRole('button', { name: 'Sign out' }).click();
    await signedIn(page, await newUser(request), '/boards');
    for (const id of [mine, gone, 999999999]) {
      await page.goto(`/boards/${id}`);
      await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Open your Boards' })).toBeVisible();
      await expect(page.locator('.shot')).toHaveCount(0);
      await expect(page.getByText('Private')).toHaveCount(0);
    }
  });

  test('is usable by keyboard: rename and delete open panels that give the focus back', async ({
    page,
    request,
  }) => {
    await signedIn(page, await newUser(request), '/boards');
    await makeBoards(page, ['Tailoring']);
    // Opened from My Boards, the page takes the focus to its heading.
    await page.goto('/boards');
    await tiles(page).first().click();
    await expect(page.getByRole('heading', { name: 'Tailoring', exact: true })).toBeFocused();

    const rename = page.getByRole('button', { name: 'Rename' });
    const remove = page.getByRole('button', { name: 'Delete this Board' });
    await page.keyboard.press('Tab');
    await expect(rename).toBeFocused();
    await expect(rename).toHaveCSS('outline-style', /solid|auto/);
    await page.keyboard.press('Enter');
    const field = page.getByRole('dialog', { name: 'Rename the Board' }).getByLabel('Name');
    await expect(field).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(field).toHaveCount(0);
    await expect(rename).toBeFocused();

    await page.keyboard.press('Enter');
    await page.getByRole('textbox', { name: 'Name' }).fill('Evening');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Evening' })).toBeVisible();
    await expect(rename).toBeFocused();

    await page.keyboard.press('Tab');
    await expect(remove).toBeFocused();
    await page.keyboard.press('Enter');
    const sure = page.getByRole('dialog', { name: 'Delete Evening?' });
    await expect(sure.getByRole('button', { name: 'Keep it' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(sure.getByRole('button', { name: 'Delete it' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL('/boards');
  });
});

test.describe('My Boards and a Board on a phone, 360 px wide, by touch', () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 740 } });

  test('both pages fit the screen and their buttons are tapped', async ({ page, request }) => {
    await signedIn(page, await newUser(request), '/?order=newest');
    const [x, y] = (await feed(page)).slice(0, 2).map((image) => image.id);
    const [board] = await makeBoards(page, ['A Board with quite a long name to wrap']);
    await saveThrough(page, board, [x, y]);
    const width = () => page.evaluate(() => document.documentElement.scrollWidth);

    await page.goto('/boards');
    await expect(tiles(page)).toHaveCount(1);
    expect(await width()).toBeLessThanOrEqual(360);
    // The prototype's Boards are one across at this width.
    const tile = await tiles(page).first().boundingBox();
    expect(tile?.width).toBeGreaterThan(180);
    await tiles(page).first().tap();

    await expect(page.locator('.shot')).toHaveCount(2);
    expect(await width()).toBeLessThanOrEqual(360);
    const rename = page.getByRole('button', { name: 'Rename' });
    const remove = page.getByRole('button', { name: 'Delete this Board' });
    for (const button of [rename, remove]) {
      const box = await button.boundingBox();
      expect(box?.x).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(360);
    }
    await rename.tap();
    const panel = page.getByRole('dialog', { name: 'Rename the Board' });
    const box = await panel.boundingBox();
    expect(box?.x).toBe(0);
    expect(box?.width).toBeLessThanOrEqual(360);
    await panel.getByLabel('Name').fill('Short');
    await panel.getByRole('button', { name: 'Rename', exact: true }).tap();
    await expect(page.getByRole('heading', { name: 'Short' })).toBeVisible();

    await remove.tap();
    await page
      .getByRole('dialog', { name: 'Delete Short?' })
      .getByRole('button', { name: 'Delete it' })
      .tap();
    await expect(page).toHaveURL('/boards');
    await expect(page.locator('.empty')).toContainText('No Boards yet');
    expect(await width()).toBeLessThanOrEqual(360);
  });
});
