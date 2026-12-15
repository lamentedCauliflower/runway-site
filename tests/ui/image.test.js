// An Image's page, as a User sees it: the Image at full size with its details,
// the rest of its show in order, and the pages for an Image that is not there.

import { expect, test } from '@playwright/test';
import { newUser, setImageHidden, signedIn } from './support.js';

/**
 * @typedef {import('@playwright/test').Page} Page
 * @typedef {{
 *   id: number, position: number,
 *   image_collection: { id: number, kind: string },
 *   collection: { id: number, designer: { id: number, name: string }, season: { year: number, term: string }, category: string, gender: string, city: { name: string } | null },
 *   renditions: { thumbnail: { url: string }, full: { url: string, width: number, height: number } },
 * }} Item
 */

const TERMS = /** @type {Record<string, string>} */ ({
  spring_summer: 'Spring / Summer',
  fall_winter: 'Fall / Winter',
  prefall: 'Prefall',
  cruise: 'Cruise',
});
const CATEGORIES = /** @type {Record<string, string>} */ ({
  ready_to_wear: 'Ready-to-Wear',
  haute_couture: 'Haute Couture',
  swim: 'Swim',
  bridal: 'Bridal',
});
const GENDERS = /** @type {Record<string, string>} */ ({ women: 'Women', men: 'Men' });

/**
 * The Images of the catalogue the Feed offers, of every kind.
 *
 * @param {Page} page
 * @param {Record<string, string>} [params]
 * @returns {Promise<Item[]>}
 */
async function feed(page, params = { kind: 'all' }) {
  const response = await page.request.get('/api/images', { params });
  expect(response.status()).toBe(200);
  return (await response.json()).items;
}

/**
 * The Images of an Image Collection, in show order, as the API gives them.
 *
 * @param {Page} page
 * @param {number} id
 * @returns {Promise<Item[]>}
 */
async function showOf(page, id) {
  const response = await page.request.get(`/api/image-collections/${id}/images`);
  expect(response.status()).toBe(200);
  return (await response.json()).items;
}

/**
 * A runway Image whose show has more Images than itself.
 *
 * @param {Page} page
 */
async function inAShow(page) {
  for (const image of await feed(page, {})) {
    const show = await showOf(page, image.image_collection.id);
    if (show.length > 1) return { image, show };
  }
  throw new Error('the sample catalogue has no runway show of more than one Image');
}

const ids = (/** @type {Item[]} */ items) => items.map((item) => String(item.id));
const shownIds = (/** @type {Page} */ page, /** @type {string} */ selector) =>
  page.locator(selector).evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-id')));

test.describe('an Image’s page', () => {
  test.beforeEach(async ({ page, request }) => {
    await signedIn(page, await newUser(request));
  });

  test('shows the full Image over its thumbnail, with every detail in words', async ({ page }) => {
    const { image } = await inAShow(page);
    await page.goto(`/images/${image.id}`);

    const { designer, season, category, gender, city } = image.collection;
    const season_ = `${TERMS[season.term]} ${season.year}`;
    const look = `Look ${image.position + 1}`;
    const big = page.locator('.frame.big');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      `${designer.name}, ${season_}, ${look}`,
    );
    await expect(page).toHaveTitle(`${designer.name}, ${season_}, ${look} · runway`);

    const photograph = big.locator('img');
    await expect(photograph).toHaveAttribute('src', image.renditions.full.url);
    await expect(photograph).toHaveAttribute('alt', `${designer.name}, ${season_}, ${look}`);
    await expect(big.locator('.pic')).toHaveAttribute('href', image.renditions.full.url);
    await expect(big.locator('.pic')).toHaveCSS(
      'background-image',
      `url("${image.renditions.thumbnail.url}")`,
    );
    await expect(big.locator('.marker')).toHaveText(look);
    await expect(big.locator('.who a')).toHaveText(designer.name);
    await expect(big.locator('.who a')).toHaveAttribute('href', `/designers/${designer.id}`);
    await expect(big.locator('.when a')).toHaveText(season_);
    await expect(big.locator('.when a')).toHaveAttribute(
      'href',
      `/collections/${image.collection.id}`,
    );
    await expect(big.locator('.small')).toHaveText(
      [CATEGORIES[category], GENDERS[gender], city?.name].filter(Boolean).join(' · '),
    );
  });

  test('names a kind that is not the runway, and its show by it', async ({ page }) => {
    const [image] = await feed(page, { kind: 'backstage' });
    await page.goto(`/images/${image.id}`);
    await expect(page.locator('.frame.big .marker')).toHaveText(`Backstage ${image.position + 1}`);
    await expect(page.locator('.frame.big .small')).toContainText('Backstage');
    await expect(page.locator('.show-head')).toContainText('The backstage, in order:');
  });

  test('reserves the Image’s space before its bytes arrive, and counts while they come', async ({
    page,
  }) => {
    const { image } = await inAShow(page);
    /** @type {(() => void)[]} */
    const held = [];
    let hold = true;
    await page.route(/\/v1\/renditions\//, (route) => {
      if (!hold) return route.continue();
      held.push(() => route.continue());
    });
    await page.goto(`/images/${image.id}`);
    const pic = page.locator('.frame.big .pic');
    await expect(pic).toBeVisible();
    await expect(page.locator('.frame.big .timer')).toBeVisible();
    const before = await pic.boundingBox();
    const { width, height } = image.renditions.full;
    expect((before?.width ?? 0) / (before?.height ?? 1)).toBeCloseTo(width / height, 1);

    hold = false;
    for (const release of held) release();
    await expect
      .poll(() =>
        page.locator('.frame.big img').evaluate((i) => i instanceof HTMLImageElement && i.complete),
      )
      .toBe(true);
    await expect(page.locator('.frame.big .timer')).toHaveCount(0);
    expect(await pic.boundingBox()).toEqual(before);
  });

  test('lists the rest of its show in order in the Grid and One at a time, marking its Image', async ({
    page,
  }) => {
    const { image, show } = await inAShow(page);
    await page.goto(`/images/${image.id}`);
    await expect(page.locator('.items.grid .shot')).toHaveCount(show.length);
    expect(await shownIds(page, '.items > [data-id]')).toEqual(ids(show));
    await expect(page.locator('.shot.current')).toHaveCount(1);
    await expect(page.locator('.shot.current')).toHaveAttribute('data-id', String(image.id));
    await expect(page.getByText('End of the show.')).toBeVisible();
    await expect(page.locator('.show-head a')).toHaveAttribute(
      'href',
      `/collections/${image.collection.id}?ic=${image.image_collection.id}`,
    );

    await page.getByRole('button', { name: 'One at a time' }).click();
    await expect(page.locator('.items.one .frame')).toHaveCount(show.length);
    expect(await shownIds(page, '.items > [data-id]')).toEqual(ids(show));
    await expect(page.locator('.frame.current')).toHaveAttribute('data-id', String(image.id));
    // The big Image is not in the list: it is still the one on top.
    await expect(page.locator('.frame.big')).toHaveCount(1);
  });

  test('the show’s items open their own Image pages', async ({ page }) => {
    const { image, show } = await inAShow(page);
    const other = show.find((item) => item.id !== image.id) ?? show[0];
    await page.goto(`/images/${image.id}`);
    await expect(page.locator('.items.grid .shot')).toHaveCount(show.length);
    await page.locator(`.shot[data-id="${other.id}"] a.pic`).click({ position: { x: 20, y: 20 } });

    await expect(page).toHaveURL(`/images/${other.id}`);
    await expect(page.locator('.frame.big')).toHaveAttribute('data-id', String(other.id));
    await expect(page.locator('.frame.big .marker')).toHaveText(`Look ${other.position + 1}`);
    await expect(page.locator('.shot.current')).toHaveAttribute('data-id', String(other.id));
    // The page changed: the heading has the focus, and the new page starts at the top.
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    expect(await page.evaluate(() => scrollY)).toBe(0);
  });

  test('an unknown id shows not found, with a way out', async ({ page }) => {
    await page.goto('/images/99999999');
    await expect(page.getByRole('heading', { name: 'Not found' })).toBeAttached();
    await expect(page.getByText('There’s no such Image')).toBeVisible();
    await expect(page.locator('.frame.big')).toHaveCount(0);
    await page.getByRole('link', { name: 'Open the Feed' }).click();
    await expect(page).toHaveURL('/');
  });

  test('a Hidden Image shows not found, and its page comes back when it is unhidden', async ({
    page,
    request,
  }) => {
    const [image] = await feed(page, { kind: 'lookbook' });
    await setImageHidden(request, image.id, true);
    try {
      await page.goto(`/images/${image.id}`);
      await expect(page.getByRole('heading', { name: 'Not found' })).toBeAttached();
      await expect(page.getByText('There’s no such Image')).toBeVisible();
      await expect(page.locator('.frame.big')).toHaveCount(0);
    } finally {
      await setImageHidden(request, image.id, false);
    }
    await page.reload();
    await expect(page.locator('.frame.big')).toHaveAttribute('data-id', String(image.id));
  });

  test('a catalogue failure offers Try again, which shows the page', async ({ page }) => {
    const { image } = await inAShow(page);
    const pattern = new RegExp(`/api/images/${image.id}$`);
    await page.route(pattern, (route) =>
      route.fulfill({
        status: 502,
        json: { error: { code: 'catalogue_failure', message: 'down' } },
      }),
    );
    await page.goto(`/images/${image.id}`);
    await expect(page.getByText('The catalogue isn’t answering right now.')).toBeVisible();
    await page.unroute(pattern);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.locator('.frame.big')).toHaveAttribute('data-id', String(image.id));
  });

  test('a failure of the show’s list offers Try again under the Image, which stays', async ({
    page,
  }) => {
    const { image, show } = await inAShow(page);
    const pattern = /\/api\/image-collections\/\d+\/images/;
    await page.route(pattern, (route) =>
      route.fulfill({
        status: 504,
        json: { error: { code: 'catalogue_timeout', message: 'slow' } },
      }),
    );
    await page.goto(`/images/${image.id}`);
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(page.locator('.frame.big')).toHaveAttribute('data-id', String(image.id));
    await page.unroute(pattern);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.locator('.items.grid .shot')).toHaveCount(show.length);
  });

  test('at 360 px the Image fills the width and nothing runs off the screen', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    const { image, show } = await inAShow(page);
    await page.goto(`/images/${image.id}`);
    await expect(page.locator('.items.grid .shot')).toHaveCount(show.length);
    const pic = await page.locator('.frame.big .pic').boundingBox();
    expect(pic?.x).toBeGreaterThanOrEqual(0);
    expect(pic?.width).toBeGreaterThan(340);
    expect((pic?.x ?? 0) + (pic?.width ?? 0)).toBeLessThanOrEqual(360);
    await expect(page.locator('.frame.big .who a')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.getByRole('button', { name: 'One at a time' }).click();
    await expect(page.locator('.items.one .frame')).toHaveCount(show.length);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });

  test('Tab goes through the Image, its Designer, its Collection, its Like, its Save and the show, with a visible focus', async ({
    page,
  }) => {
    const { image, show } = await inAShow(page);
    await page.goto(`/images/${image.id}`);
    await expect(page.locator('.items.grid .shot')).toHaveCount(show.length);
    const big = page.locator('.frame.big');
    await page.getByRole('heading', { level: 1 }).focus();
    await page.keyboard.press('Tab');
    await expect(big.locator('a.pic')).toBeFocused();
    await expect(big.locator('a.pic')).toHaveCSS('outline-style', 'solid');
    await page.keyboard.press('Tab');
    await expect(big.locator('.who a')).toBeFocused();
    await expect(big.locator('.who a')).toHaveCSS('outline-style', 'solid');
    await page.keyboard.press('Tab');
    await expect(big.locator('.when a')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(big.locator('.like')).toBeFocused();
    await expect(big.locator('.like')).toHaveCSS('outline-style', 'solid');
    await page.keyboard.press('Tab');
    await expect(big.locator('.save')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('.show-head a')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('.shot').first().locator('a.pic')).toBeFocused();

    // Enter on an Image of the show opens its page.
    const first = String(show[0].id);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(`/images/${first}`);
    await expect(page.locator('.frame.big')).toHaveAttribute('data-id', first);
  });
});
