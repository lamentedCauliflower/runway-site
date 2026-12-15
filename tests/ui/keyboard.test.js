// The main interactions done with the keyboard alone: sign in, filter the Feed,
// switch views, Like, Save to a Board and make one, open an Image and go Back,
// rename and delete a Board, and sign out. Focus is always in sight, and moves
// sensibly when the page changes.

import { expect, test } from '@playwright/test';
import { newUser } from './support.js';

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').Locator} Locator */

/**
 * Presses Tab until the control has the focus, as a keyboard User does; fails
 * when it is not reached. Every stop on the way must show a focus ring.
 *
 * @param {Page} page
 * @param {Locator} control
 * @param {number} [limit]
 */
async function tabTo(page, control, limit = 120) {
  const target = control.first();
  for (let presses = 0; presses < limit; presses++) {
    if (await target.evaluate((node) => node === document.activeElement).catch(() => false)) {
      return;
    }
    await page.keyboard.press('Tab');
    // Each stop on the way, not only the last, is drawn with a ring.
    await expectRing(page);
  }
  await expect(target, 'reached with the Tab key').toBeFocused();
}

/**
 * Puts the sequential focus back at the top of the page, as a User does who
 * has reached the dock and starts over: the next Tab is the page's first stop.
 *
 * @param {Page} page
 */
async function fromTop(page) {
  await page.locator('#page').focus();
}

/** The focus is on something that draws a ring, and not on the page's body. @param {Page} page */
async function expectRing(page) {
  const ring = await page.evaluate(() => {
    const element = document.activeElement;
    if (!element || element === document.body) return 'body';
    const style = getComputedStyle(element);
    const drawn = style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0;
    return drawn || style.boxShadow !== 'none'
      ? 'ring'
      : `no ring on ${element.tagName}.${element.className}`;
  });
  expect(ring, 'the focus is in sight').toBe('ring');
}

/** The focus is on something: not lost to the body after the page changed. @param {Page} page */
async function expectFocusKept(page) {
  expect(
    await page.evaluate(() => document.activeElement !== document.body && !!document.activeElement),
    'the focus has not been lost',
  ).toBe(true);
}

test.describe('by keyboard alone', () => {
  test('sign in, filter the Feed, switch views, Like, Save and make a Board, open an Image and go Back, sign out', async ({
    page,
    request,
  }) => {
    const user = await newUser(request);

    // Sign in: Tab to the fields, type, Enter.
    await page.goto('/sign-in');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await tabTo(page, page.getByLabel('Email address'));
    await page.keyboard.type(user.email);
    await tabTo(page, page.getByLabel('Password', { exact: true }));
    await page.keyboard.type(user.password);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('navigation', { name: 'Places' })).toBeVisible();
    await expect(page).toHaveURL('/');
    // The page changed, and the focus went to its heading.
    await expect(page.getByRole('heading', { level: 1, name: 'The Feed' })).toBeFocused();
    await expect(page.locator('.shot').first()).toBeVisible();

    // Filter the Feed: a phrase opens its choices, a choice is made with Enter.
    const line = page.getByRole('group', { name: 'Order and filters' });
    await tabTo(page, line.getByRole('button', { name: 'Category' }));
    await page.keyboard.press('Enter');
    const category = page.getByRole('dialog', { name: 'Category' });
    await expect(category).toBeVisible();
    await expectFocusKept(page);
    expect(
      await page.evaluate(() => document.activeElement?.closest('dialog') !== null),
      'the focus went into the panel',
    ).toBe(true);
    await tabTo(page, category.getByRole('button', { name: 'Ready-to-Wear' }));
    await page.keyboard.press('Enter');
    await expect(category).toHaveCount(0);
    await expect(page).toHaveURL(/category=ready_to_wear/);
    await expectFocusKept(page);
    // Escape closes a panel and the focus goes back to its phrase.
    await tabTo(page, line.getByRole('button', { name: 'Ready-to-Wear' }));
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expectFocusKept(page);
    await expect(page.locator('.shot').first()).toBeVisible();

    // Switch views with Space; the pressed state follows and the focus stays.
    const oneAtATime = page.getByRole('button', { name: 'One at a time' });
    await tabTo(page, oneAtATime);
    await page.keyboard.press('Space');
    await expect(oneAtATime).toHaveAttribute('aria-pressed', 'true');
    await expect(oneAtATime).toBeFocused();
    const grid = page.getByRole('button', { name: 'Grid' });
    await page.keyboard.press('Shift+Tab');
    await expect(grid).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(grid).toHaveAttribute('aria-pressed', 'true');
    await expect(grid).toBeFocused();
    await expect(page.locator('.shot').first()).toBeVisible();

    // Like, from the focus alone: the item's words come up with it.
    const shot = page.locator('.shot').first();
    const like = shot.locator('.like');
    await fromTop(page);
    await tabTo(page, like);
    await expect(like).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(like).toHaveAttribute('aria-pressed', 'true');
    await expect(like).toBeFocused();

    // Save: the panel takes the focus, a new Board is made and Saves, Escape gives the focus back.
    const save = shot.locator('.save');
    await tabTo(page, save);
    await page.keyboard.press('Enter');
    const saving = page.getByRole('dialog', { name: 'Save to Boards' });
    await expect(saving).toBeVisible();
    expect(
      await page.evaluate(() => document.activeElement?.closest('dialog') !== null),
      'the focus went into the panel',
    ).toBe(true);
    await tabTo(page, saving.getByLabel('A new Board'));
    await page.keyboard.type('Evening');
    await page.keyboard.press('Enter');
    await expect(saving.getByRole('button', { name: 'Evening', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.keyboard.press('Escape');
    await expect(saving).toHaveCount(0);
    await expect(save).toBeFocused();
    await expect(save).toHaveText('On 1 Board');

    // Open the Image with Enter on its picture: its page takes the focus to its heading.
    const id = await shot.getAttribute('data-id');
    await fromTop(page);
    await tabTo(page, shot.locator('a.pic'));
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(`/images/${id}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    // The browser's Back brings the Feed again, and the focus is on the Image that was opened.
    await page.goBack();
    await expect(page).toHaveURL(/category=ready_to_wear/);
    await expect(page.locator(`.shot[data-id="${id}"] a.pic`)).toBeFocused();
    await expectRing(page);

    // Sign out.
    await tabTo(page, page.getByRole('button', { name: 'Sign out' }));
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL('/sign-in');
    await expect(page.getByRole('navigation', { name: 'Places' })).toBeHidden();
    // The page changed, and the focus went to its heading.
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  });

  test('the places in the dock, a Board renamed and deleted', async ({ page, request }) => {
    const user = await newUser(request);
    await page.goto('/sign-in');
    await page.getByLabel('Email address').fill(user.email);
    await page.getByLabel('Password', { exact: true }).fill(user.password);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('navigation', { name: 'Places' })).toBeVisible();
    expect((await page.request.post('/api/boards', { data: { name: 'Tailoring' } })).status()).toBe(
      201,
    );

    // Boards, by its link in the dock.
    const dock = page.getByRole('navigation', { name: 'Places' });
    await tabTo(page, dock.getByRole('link', { name: 'Boards' }));
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL('/boards');
    await expect(page.getByRole('heading', { level: 1, name: 'Boards' })).toBeFocused();
    await expect(dock.getByRole('link', { name: 'Boards' })).toHaveAttribute(
      'aria-current',
      'page',
    );

    // Into the Board.
    await tabTo(page, page.getByRole('link', { name: /Tailoring/ }));
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Tailoring' })).toBeFocused();

    // Rename it.
    await tabTo(page, page.getByRole('button', { name: 'Rename' }));
    await page.keyboard.press('Enter');
    const rename = page.getByRole('dialog', { name: 'Rename the Board' });
    await expect(rename.getByLabel('Name')).toBeFocused();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('Evening wear');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Evening wear' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Rename' })).toBeFocused();

    // Delete it: the safe choice has the focus, and Shift+Tab reaches Delete it.
    await tabTo(page, page.getByRole('button', { name: /^Delete/ }));
    await page.keyboard.press('Enter');
    const sure = page.getByRole('dialog', { name: /Delete/ });
    await expect(sure.getByRole('button', { name: 'Keep it' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(sure.getByRole('button', { name: 'Delete it' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL('/boards');
    await expect(page.getByRole('heading', { level: 1, name: 'Boards' })).toBeFocused();
    await expect(page.getByRole('link', { name: /Evening wear/ })).toHaveCount(0);
  });

  test('a wrong password is told at the field, and the focus is there to try again', async ({
    page,
    request,
  }) => {
    const user = await newUser(request);
    await page.goto('/sign-in');
    await tabTo(page, page.getByLabel('Email address'));
    await page.keyboard.type(user.email);
    await page.keyboard.press('Tab');
    await page.keyboard.type('not the password');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alert').or(page.locator('.error')).first()).toContainText(
      /wrong email or password/i,
    );
    // The focus stays on the password field, in sight, to type again.
    const password = page.getByLabel('Password', { exact: true });
    await expect(password).toBeFocused();
    await expectRing(page);
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type(user.password);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL('/');
  });
});
