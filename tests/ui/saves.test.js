// Save to Boards from every list of Images and the Image's page, through the
// Save panel: several Boards in one go, removing from one, a new Board made
// while Saving and a taken name refused, a failed Save rolled back, and the
// panel by keyboard and at phone width.

import { expect, test } from '@playwright/test';
import { newUser, signedIn, signInThroughForm } from './support.js';

/** @typedef {import('@playwright/test').Page} Page */

/**
 * The first Images the Feed gives, newest Season first.
 *
 * @param {Page} page
 * @returns {Promise<{ id: number }[]>}
 */
async function feed(page) {
  const response = await page.request.get('/api/images', { params: { order: 'newest' } });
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
 * The Boards that hold an Image, as the API says.
 *
 * @param {Page} page
 * @param {number} id
 * @returns {Promise<number[]>}
 */
async function heldBy(page, id) {
  const image = await (await page.request.get(`/api/images/${id}`)).json();
  return [...image.board_ids].sort((a, b) => a - b);
}

/** The names of the User's Boards, as the API lists them. @param {Page} page */
async function boardNames(page) {
  const { items } = await (await page.request.get('/api/boards')).json();
  return /** @type {{ name: string }[]} */ (items).map((board) => board.name);
}

/**
 * Opens the Save panel from an item the way a pointer does: over the item first, which brings its words up.
 *
 * @param {import('@playwright/test').Locator} item
 */
async function pressSave(item) {
  await item.hover();
  await item.locator('.save').click();
}

const panel = (/** @type {Page} */ page) => page.getByRole('dialog', { name: 'Save to Boards' });
const board = (/** @type {Page} */ page, /** @type {string} */ name) =>
  panel(page).getByRole('button', { name, exact: true });
const status = (/** @type {Page} */ page) => page.locator('#dock .status');

test.describe('Save', () => {
  test.beforeEach(async ({ page, request }) => {
    await signedIn(page, await newUser(request), '/?order=newest');
    await expect(page.locator('.shot').first()).toBeVisible();
  });

  test('to several Boards in one go, and the Saved mark shows at once', async ({ page }) => {
    const [tailoring, knitwear, spare] = await makeBoards(page, ['Tailoring', 'Knitwear', 'Spare']);
    const shot = page.locator('.shot').first();
    const id = Number(await shot.getAttribute('data-id'));
    await expect(shot.locator('.save')).toHaveText('Save');

    await pressSave(shot);
    await expect(panel(page)).toBeVisible();
    await expect(panel(page).getByRole('heading')).toContainText('Save Look 1 by');
    await expect(board(page, 'Tailoring')).toHaveAttribute('aria-pressed', 'false');

    await board(page, 'Tailoring').click();
    await board(page, 'Knitwear').click();
    await expect(board(page, 'Tailoring')).toHaveAttribute('aria-pressed', 'true');
    await expect(board(page, 'Knitwear')).toHaveAttribute('aria-pressed', 'true');
    await expect(board(page, 'Spare')).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => heldBy(page, id)).toEqual([tailoring, knitwear].sort((a, b) => a - b));
    expect(spare).toBeGreaterThan(0);

    // The panel stays open for more; closing it shows the mark on the Image.
    await expect(panel(page)).toBeVisible();
    await panel(page).getByRole('button', { name: 'Done' }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(shot.locator('.save')).toHaveText('On 2 Boards');
    await expect(shot.locator('.marks')).toHaveText('On 2 Boards');
    await expect(shot.locator('.save')).toBeFocused();
  });

  test('removes the Image from one Board and keeps the other', async ({ page }) => {
    const [tailoring, knitwear] = await makeBoards(page, ['Tailoring', 'Knitwear']);
    const shot = page.locator('.shot').first();
    const id = Number(await shot.getAttribute('data-id'));
    for (const b of [tailoring, knitwear]) {
      expect((await page.request.put(`/api/boards/${b}/saves/${id}`)).status()).toBe(204);
    }
    await page.reload();
    await expect(page.locator('.shot').first()).toBeVisible();
    await expect(shot.locator('.save')).toHaveText('On 2 Boards');
    await pressSave(shot);
    await expect(board(page, 'Tailoring')).toHaveAttribute('aria-pressed', 'true');
    await expect(board(page, 'Knitwear')).toHaveAttribute('aria-pressed', 'true');

    await board(page, 'Tailoring').click();
    await expect(board(page, 'Tailoring')).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => heldBy(page, id)).toEqual([knitwear]);
    await page.keyboard.press('Escape');
    await expect(shot.locator('.save')).toHaveText('On 1 Board');
  });

  test('a new Board made while Saving holds the Image', async ({ page }) => {
    await makeBoards(page, ['Tailoring']);
    const shot = page.locator('.shot').first();
    const id = Number(await shot.getAttribute('data-id'));
    await pressSave(shot);
    await expect(board(page, 'Tailoring')).toBeVisible();

    await panel(page).getByLabel('A new Board').fill('  Evening  ');
    await panel(page).getByRole('button', { name: 'Make it and Save' }).click();
    await expect(board(page, 'Evening')).toHaveAttribute('aria-pressed', 'true');
    await expect(board(page, 'Tailoring')).toHaveAttribute('aria-pressed', 'false');
    await expect(panel(page).getByLabel('A new Board')).toHaveValue('');
    expect(await boardNames(page)).toContain('Evening');
    const boards = await (await page.request.get('/api/boards')).json();
    const evening = boards.items.find((/** @type {{ name: string }} */ b) => b.name === 'Evening');
    await expect.poll(() => heldBy(page, id)).toEqual([evening.id]);
    await page.keyboard.press('Escape');
    await expect(shot.locator('.save')).toHaveText('On 1 Board');
  });

  test('a user with no Boards is told so, and can still make one', async ({ page }) => {
    const shot = page.locator('.shot').first();
    await pressSave(shot);
    await expect(panel(page)).toContainText('You have no Boards yet');
    await panel(page).getByLabel('A new Board').fill('First');
    await panel(page).getByLabel('A new Board').press('Enter');
    await expect(board(page, 'First')).toHaveAttribute('aria-pressed', 'true');
    await expect(panel(page)).not.toContainText('You have no Boards yet');
  });

  test('a name already used is refused at the field, and creates nothing', async ({ page }) => {
    const [tailoring] = await makeBoards(page, ['Tailoring']);
    const shot = page.locator('.shot').first();
    const id = Number(await shot.getAttribute('data-id'));
    await pressSave(shot);
    const field = panel(page).getByLabel('A new Board');
    await field.fill('Tailoring');
    await panel(page).getByRole('button', { name: 'Make it and Save' }).click();

    await expect(panel(page)).toContainText('You already have a Board with that name.');
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('Tailoring');
    expect(await boardNames(page)).toEqual(['Tailoring']);
    expect(await heldBy(page, id)).toEqual([]);
    expect(tailoring).toBeGreaterThan(0);

    // Typing again takes the mark off the field.
    await field.fill('Tailoring 2');
    await expect(field).not.toHaveAttribute('aria-invalid');
  });

  test('a name of only spaces is refused at the field', async ({ page }) => {
    const shot = page.locator('.shot').first();
    await pressSave(shot);
    await panel(page).getByLabel('A new Board').fill('   ');
    await panel(page).getByRole('button', { name: 'Make it and Save' }).click();
    await expect(panel(page)).toContainText('A Board’s name is 1 to 100 characters.');
    expect(await boardNames(page)).toEqual([]);
  });

  test('a new Board that fails for another reason says so and does not blame the name', async ({
    page,
  }) => {
    await page.route('**/api/boards', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({ status: 500, json: { error: { code: 'internal', message: 'it broke' } } })
        : route.continue(),
    );
    const shot = page.locator('.shot').first();
    await pressSave(shot);
    const field = panel(page).getByLabel('A new Board');
    await field.fill('Tailoring');
    await panel(page).getByRole('button', { name: 'Make it and Save' }).click();

    await expect(panel(page)).toContainText('Something went wrong on the site.');
    await expect(field).not.toHaveAttribute('aria-invalid');
    await expect(field).toHaveValue('Tailoring');
  });

  test('a Boards list with a malformed Board is refused whole, not drawn in part', async ({
    page,
  }) => {
    await page.route('**/api/boards', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ json: { items: [{ id: 1, name: 'Tailoring' }, { id: 'x' }] } })
        : route.continue(),
    );
    const shot = page.locator('.shot').first();
    await pressSave(shot);
    await expect(panel(page).locator('.err')).toContainText('Something went wrong on the site.');
    await expect(board(page, 'Tailoring')).toHaveCount(0);
  });

  test('a failed Save is rolled back, in the panel and the dock', async ({ page }) => {
    await makeBoards(page, ['Tailoring']);
    await page.route('**/api/boards/*/saves/*', (route) =>
      route.fulfill({ status: 500, json: { error: { code: 'internal', message: 'it broke' } } }),
    );
    const shot = page.locator('.shot').first();
    const id = Number(await shot.getAttribute('data-id'));
    await pressSave(shot);
    await board(page, 'Tailoring').click();

    await expect(panel(page).getByRole('alert')).toContainText('isn’t on Tailoring');
    await expect(panel(page).getByRole('alert')).toContainText('Something went wrong on the site.');
    await expect(status(page)).toContainText('isn’t on Tailoring');
    await expect(board(page, 'Tailoring')).toHaveAttribute('aria-pressed', 'false');
    expect(await heldBy(page, id)).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(shot.locator('.save')).toHaveText('Save');
    await expect(shot.locator('.marks')).toBeHidden();
  });

  test('a failed removal puts the mark back', async ({ page }) => {
    const [tailoring] = await makeBoards(page, ['Tailoring']);
    const shot = page.locator('.shot').first();
    const id = Number(await shot.getAttribute('data-id'));
    expect((await page.request.put(`/api/boards/${tailoring}/saves/${id}`)).status()).toBe(204);
    await page.reload();
    await expect(shot.locator('.save')).toHaveText('On 1 Board');
    await page.route('**/api/boards/*/saves/*', (route) => route.fulfill({ status: 502 }));
    await pressSave(shot);
    await board(page, 'Tailoring').click();
    await expect(status(page)).toContainText('is still on Tailoring');
    await expect(board(page, 'Tailoring')).toHaveAttribute('aria-pressed', 'true');
    await expect(panel(page).getByRole('alert')).toContainText('The catalogue isn’t answering');
  });

  test('is usable by keyboard: focus stays inside while open and returns on close', async ({
    page,
  }) => {
    await makeBoards(page, ['Tailoring', 'Knitwear']);
    const shot = page.locator('.shot').first();
    const id = Number(await shot.getAttribute('data-id'));
    const save = shot.locator('.save');
    await save.focus();
    await page.keyboard.press('Enter');
    await expect(panel(page)).toBeVisible();
    // The focus goes to the first Board once the list is there.
    await expect(board(page, 'Knitwear')).toBeFocused();

    await page.keyboard.press('Space');
    await expect(board(page, 'Knitwear')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Tab');
    await expect(board(page, 'Tailoring')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(board(page, 'Tailoring')).toHaveAttribute('aria-pressed', 'true');

    // Tab goes round the panel and never reaches the page behind.
    for (let step = 0; step < 8; step++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => !!document.activeElement?.closest('dialog.panel'))).toBe(
        true,
      );
    }

    await page.keyboard.press('Escape');
    await expect(panel(page)).toHaveCount(0);
    await expect(save).toBeFocused();
    await expect(save).toHaveText('On 2 Boards');
    expect((await heldBy(page, id)).length).toBe(2);
  });

  test('one at a time and the Image page Save too, and the mark agrees everywhere', async ({
    page,
  }) => {
    const [tailoring] = await makeBoards(page, ['Tailoring']);
    const [image] = await feed(page);
    await page.getByRole('button', { name: 'One at a time' }).click();
    const frame = page.locator(`.frame[data-id="${image.id}"]`);
    await frame.hover();
    await frame.locator('.save').click();
    await board(page, 'Tailoring').click();
    await expect(board(page, 'Tailoring')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    await expect(frame.locator('.save')).toHaveText('On 1 Board');
    await expect(frame.locator('.on')).toHaveText('On Tailoring');

    // The Image's page shows it on the big Image, and the show below.
    await page.goto(`/images/${image.id}`);
    const big = page.locator('.frame.big');
    await expect(big.locator('.save')).toHaveText('On 1 Board');
    await expect(big.locator('.on')).toHaveText('On Tailoring');
    await big.locator('.save').click();
    await expect(board(page, 'Tailoring')).toHaveAttribute('aria-pressed', 'true');
    await board(page, 'Tailoring').click();
    await expect(board(page, 'Tailoring')).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('Escape');
    await expect(big.locator('.save')).toHaveText('Save');
    await expect(big.locator('.save')).toBeFocused();
    // The same Image in the show below agrees.
    await expect(page.locator(`.images [data-id="${image.id}"] .save`)).toHaveText('Save');
    await expect.poll(() => heldBy(page, image.id)).toEqual([]);
    expect(tailoring).toBeGreaterThan(0);
  });

  test('a User who signs in after another in the same page sees only their own Boards and Saves', async ({
    page,
    request,
  }) => {
    const [mine] = await makeBoards(page, ['Private to A']);
    const shot = page.locator('.shot').first();
    const id = Number(await shot.getAttribute('data-id'));
    await pressSave(shot);
    await expect(board(page, 'Private to A')).toBeVisible();
    await board(page, 'Private to A').click();
    await expect.poll(() => heldBy(page, id)).toEqual([mine]);
    await page.keyboard.press('Escape');
    await expect(shot.locator('.save')).toHaveText('On 1 Board');
    // Opening the panel again leaves A's Boards in the cache.
    await pressSave(shot);
    await expect(board(page, 'Private to A')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');

    // The page is never reloaded between the two Users.
    await page
      .getByRole('navigation', { name: 'Places' })
      .getByRole('button', { name: 'Sign out' })
      .click();
    await expect(page).toHaveURL(/\/sign-in$/);
    const other = await newUser(request);
    await signInThroughForm(page, other);
    await page
      .getByRole('navigation', { name: 'Places' })
      .getByRole('link', { name: 'Feed' })
      .click();
    await expect(page.locator('.shot').first()).toBeVisible();
    await makeBoards(page, ['Private to B']);

    const same = page.locator(`.shot[data-id="${id}"]`);
    await expect(same.locator('.save')).toHaveText('Save');
    await pressSave(same);
    await expect(board(page, 'Private to B')).toBeVisible();
    await expect(board(page, 'Private to B')).toHaveAttribute('aria-pressed', 'false');
    await expect(panel(page).getByText('Private to A')).toHaveCount(0);
  });

  /**
   * Holds the first call to `url` that `method` makes, and lets the rest through.
   * `release` answers the held call with `status`, and resolves once it is answered.
   *
   * @param {Page} page
   * @param {RegExp} url
   * @param {string} method
   */
  async function holdFirst(page, url, method) {
    /** @type {(status: number) => Promise<void>} */
    let release = async () => {};
    let held = false;
    await page.route(url, async (route) => {
      if (held || route.request().method() !== method) return route.continue();
      held = true;
      release = async (status) => {
        await route.fulfill({
          status,
          contentType: 'application/json',
          body: JSON.stringify({ code: 'internal', message: 'it broke' }),
        });
      };
    });
    return {
      release: (/** @type {number} */ status) => release(status),
      isHeld: () => held,
    };
  }

  /** Signs the User out and the next in, in the same page, and back to the Feed. @param {Page} page @param {import('@playwright/test').APIRequestContext} request */
  async function nextUser(page, request) {
    await page
      .getByRole('navigation', { name: 'Places' })
      .getByRole('button', { name: 'Sign out' })
      .click();
    await expect(page).toHaveURL(/\/sign-in$/);
    await signInThroughForm(page, await newUser(request));
    await page
      .getByRole('navigation', { name: 'Places' })
      .getByRole('link', { name: 'Feed' })
      .click();
    await expect(page.locator('.shot').first()).toBeVisible();
  }

  test('a Like of the last User still on its way does not undo the next User’s Like', async ({
    page,
    request,
  }) => {
    const shot = page.locator('.shot').first();
    const id = Number(await shot.getAttribute('data-id'));
    const held = await holdFirst(page, new RegExp(`/api/images/${id}/like$`), 'PUT');
    await shot.hover();
    await shot.locator('.like').click();
    await expect.poll(held.isHeld).toBe(true);

    await nextUser(page, request);
    const same = page.locator(`.shot[data-id="${id}"]`);
    await same.hover();
    await same.locator('.like').click();
    await expect(same.locator('.like')).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(async () => {
        const { items } = await (await page.request.get('/api/likes')).json();
        return /** @type {{ id: number }[]} */ (items).map((image) => image.id);
      })
      .toEqual([id]);

    const answered = page.waitForResponse(
      (response) => response.url().endsWith(`/api/images/${id}/like`) && response.status() === 500,
    );
    await held.release(500);
    await answered;
    // Let the answer reach the page's code.
    await page.evaluate(() => new Promise((done) => setTimeout(done, 200)));
    await expect(same.locator('.like')).toHaveAttribute('aria-pressed', 'true');
    await expect(status(page)).not.toContainText('isn’t Liked');
    expect(await page.locator('#dock .status').allTextContents()).not.toContain('it broke');
  });

  test('a Save of the last User still on its way does not put its failure to the next User', async ({
    page,
    request,
  }) => {
    const [mine] = await makeBoards(page, ['Private to A']);
    const shot = page.locator('.shot').first();
    const id = Number(await shot.getAttribute('data-id'));
    const held = await holdFirst(page, new RegExp(`/api/boards/${mine}/saves/${id}$`), 'PUT');
    await pressSave(shot);
    await board(page, 'Private to A').click();
    await expect.poll(held.isHeld).toBe(true);
    await page.keyboard.press('Escape');

    await nextUser(page, request);
    const answered = page.waitForResponse(
      (response) => response.url().endsWith(`/saves/${id}`) && response.status() === 500,
    );
    await held.release(500);
    await answered;
    await page.evaluate(() => new Promise((done) => setTimeout(done, 200)));
    await expect(status(page)).not.toContainText('isn’t on');
    await expect(page.locator(`.shot[data-id="${id}"] .save`)).toHaveText('Save');
  });

  test('a page of Images the last User asked for, answered for the next, does not mark theirs', async ({
    page,
    request,
  }) => {
    const id = (await feed(page))[0].id;
    expect((await page.request.put(`/api/images/${id}/like`)).ok()).toBe(true);
    const [mine] = await makeBoards(page, ['Private to A']);
    expect((await page.request.put(`/api/boards/${mine}/saves/${id}`)).ok()).toBe(true);
    // What the API would have answered A: the Image Liked and Saved by A.
    const asA = await (
      await page.request.get('/api/images', { params: { order: 'newest' } })
    ).json();
    expect(asA.items.find((/** @type {{ id: number }} */ image) => image.id === id).liked).toBe(
      true,
    );

    // The sample catalogue fits one page, so A's Feed is told there is a next one, and that is held.
    /** @type {(() => Promise<void>) | undefined} */
    let release;
    await page.route(/\/api\/images\?/, async (route) => {
      if (release) return route.continue();
      const url = new URL(route.request().url());
      if (url.searchParams.get('cursor') === null) {
        const real = await (await route.fetch()).json();
        return route.fulfill({ json: { ...real, next_cursor: 'p2' } });
      }
      release = () => route.fulfill({ json: { items: asA.items, next_cursor: null } });
    });
    await page.goto('/?order=newest');
    await expect(page.locator('.shot').first()).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect.poll(() => release !== undefined).toBe(true);

    await nextUser(page, request);
    const same = page.locator(`.shot[data-id="${id}"]`);
    await expect(same.locator('.like')).toHaveAttribute('aria-pressed', 'false');
    await release?.();
    // Let the answer reach the page's code.
    await page.evaluate(() => new Promise((done) => setTimeout(done, 200)));

    await same.hover();
    const sent = page.waitForRequest((r) => r.url().endsWith(`/api/images/${id}/like`));
    await same.locator('.like').click();
    expect((await sent).method()).toBe('PUT');
    await expect(same.locator('.like')).toHaveAttribute('aria-pressed', 'true');
    await expect(same.locator('.save')).toHaveText('Save');
  });
});

test.describe('Save on a phone, 360 px wide, by touch', () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 740 } });

  test('the Save button is there without hover, and the panel fits the screen', async ({
    page,
    request,
  }) => {
    await signedIn(page, await newUser(request), '/?order=newest');
    await makeBoards(page, ['Tailoring', 'Knitwear']);
    await page.reload();
    const shot = page.locator('.shot').first();
    await expect(shot).toBeVisible();
    // Under a touch screen the words and buttons sit under the photograph: no hover needed.
    expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true);
    const save = shot.locator('.save');
    await expect(save).toBeVisible();
    const inside = await save.evaluate((button) => {
      const box = button.getBoundingClientRect();
      return box.right <= (button.closest('.shot')?.getBoundingClientRect().right ?? 0) + 1;
    });
    expect(inside).toBe(true);
    await save.tap();
    await expect(board(page, 'Tailoring')).toBeVisible();
    const box = await panel(page).boundingBox();
    expect(box?.x).toBe(0);
    expect(box?.width).toBeLessThanOrEqual(360);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );

    await board(page, 'Tailoring').tap();
    await expect(board(page, 'Tailoring')).toHaveAttribute('aria-pressed', 'true');
    await panel(page).getByLabel('A new Board').fill('Evening');
    await panel(page).getByRole('button', { name: 'Make it and Save' }).tap();
    await expect(board(page, 'Evening')).toHaveAttribute('aria-pressed', 'true');
    const done = panel(page).getByRole('button', { name: 'Done' });
    expect(await done.evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight)).toBe(
      true,
    );
    await done.tap();
    await expect(save).toHaveText('On 2 Boards');
  });
});
