// The Feed's order and filters: read as a sentence in the dock, each phrase
// opening its choices, and kept in the address. The real stack answers every
// request, including the 400 for a wrong order or filter.

import { expect, test } from '@playwright/test';
import { newUser, signedIn } from './support.js';

/** The term words the Season panel uses. */
const TERM = /** @type {Record<string, string>} */ ({
  spring_summer: 'Spring / Summer',
  fall_winter: 'Fall / Winter',
  prefall: 'Prefall',
  cruise: 'Cruise',
});

/**
 * Collects every request the page makes to `/api`, as URLs, as the test runs.
 *
 * @param {import('@playwright/test').Page} page
 * @returns {URL[]}
 */
function watch(page) {
  /** @type {URL[]} */
  const seen = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/')) seen.push(url);
  });
  return seen;
}

/** @param {URL[]} seen @param {string} path */
const lastTo = (seen, path) => seen.findLast((url) => url.pathname === path);

/**
 * The fields of a list item the tests read: a Designer, a City or a Season.
 *
 * @typedef {object} Sample
 * @property {number} id
 * @property {string} name
 * @property {string} country
 * @property {number} year
 * @property {string} term
 */

/**
 * What an API list answers with, read through the signed-in page.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} path
 * @returns {Promise<Sample[]>}
 */
async function items(page, path) {
  const response = await page.request.get(path);
  expect(response.status()).toBe(200);
  const body = /** @type {{ items: Sample[] }} */ (await response.json());
  return body.items;
}

/** The line in the dock. @param {import('@playwright/test').Page} page */
const line = (page) => page.getByRole('group', { name: 'Order and filters' });

/** The panel that is open. @param {import('@playwright/test').Page} page @param {string} name */
const panel = (page, name) => page.getByRole('dialog', { name });

test.describe('the Feed’s order and filters', () => {
  test.beforeEach(async ({ page, request }) => {
    await signedIn(page, await newUser(request));
  });

  test('read as a sentence, each phrase opens its choices and a choice updates the address and the list', async ({
    page,
  }) => {
    const seen = watch(page);
    await expect(page.locator('.shot')).toHaveCount(10);
    await expect(line(page).locator('.sentence')).toHaveText('Runway images, shuffled.');

    // Designer, found by searching.
    const [designer] = await items(page, '/api/designers');
    await line(page).getByRole('button', { name: 'Designer', exact: true }).click();
    await expect(panel(page, 'Designer')).toBeVisible();
    await panel(page, 'Designer').getByLabel('Find a Designer').fill(designer.name);
    await panel(page, 'Designer').getByRole('button', { name: designer.name }).first().click();
    await expect(panel(page, 'Designer')).toHaveCount(0);
    await expect(page).toHaveURL(`/?designer=${designer.id}`);
    await expect(line(page).locator('.sentence')).toHaveText(
      `Runway images by ${designer.name}, shuffled.`,
    );
    expect(lastTo(seen, '/api/images')?.searchParams.get('designer')).toBe(String(designer.id));

    // Season: a whole year, then one term of every year, then one Season.
    const [season] = await items(page, '/api/seasons');
    const term = TERM[season.term];
    await line(page).getByRole('button', { name: 'Season', exact: true }).click();
    await panel(page, 'Season')
      .getByRole('button', { name: String(season.year), exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`season_year=${season.year}(&|$)`));
    expect(lastTo(seen, '/api/images')?.searchParams.get('season_term')).toBeNull();
    await expect(line(page).getByRole('button', { name: `from ${season.year}` })).toBeVisible();

    await line(page)
      .getByRole('button', { name: `from ${season.year}` })
      .click();
    await panel(page, 'Season').getByRole('button', { name: 'Every Season' }).click();
    await expect(page).toHaveURL(`/?designer=${designer.id}`);
    await line(page).getByRole('button', { name: 'Season', exact: true }).click();
    await panel(page, 'Season').getByRole('button', { name: term, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`season_term=${season.term}(&|$)`));
    await expect(line(page).getByRole('button', { name: `from every ${term}` })).toBeVisible();

    await line(page)
      .getByRole('button', { name: `from every ${term}` })
      .click();
    await panel(page, 'Season')
      .getByRole('button', { name: `${term} ${season.year}`, exact: true })
      .click();
    const both = lastTo(seen, '/api/images');
    await expect(page).toHaveURL(new RegExp(`season_year=${season.year}`));
    await expect
      .poll(() => lastTo(seen, '/api/images')?.searchParams.get('season_term'))
      .toBe(season.term);
    expect(both).toBeDefined();

    // Category and Gender.
    await line(page).getByRole('button', { name: 'Category' }).click();
    await panel(page, 'Category').getByRole('button', { name: 'Ready-to-Wear' }).click();
    await line(page).getByRole('button', { name: 'Women or men' }).click();
    await panel(page, 'Women or men').getByRole('button', { name: 'Women', exact: true }).click();
    await expect(page).toHaveURL(/category=ready_to_wear/);
    await expect(page).toHaveURL(/gender=women/);

    // City, from the API's own list.
    const [city] = await items(page, '/api/cities');
    await line(page).getByRole('button', { name: 'City', exact: true }).click();
    await panel(page, 'City')
      .getByRole('button', { name: `${city.name}, ${city.country}` })
      .click();
    await expect(page).toHaveURL(new RegExp(`city=${city.id}`));
    await expect(line(page).getByRole('button', { name: `shown in ${city.name}` })).toBeVisible();

    // Kind: every kind is `kind=all`; the default kind leaves the address.
    await line(page).getByRole('button', { name: 'Runway images' }).click();
    await panel(page, 'Kind of image').getByRole('button', { name: 'Every kind' }).click();
    await expect(page).toHaveURL(/kind=all/);
    await expect(line(page).getByRole('button', { name: 'Images of every kind' })).toBeVisible();
    await line(page).getByRole('button', { name: 'Images of every kind' }).click();
    await panel(page, 'Kind of image').getByRole('button', { name: 'Runway' }).click();
    await expect(page).not.toHaveURL(/kind=/);

    // Every one of them together was in the last request.
    await expect
      .poll(() => lastTo(seen, '/api/images')?.searchParams.get('city'))
      .toBe(String(city.id));
    const request = lastTo(seen, '/api/images');
    expect(request).toBeDefined();
    for (const name of ['designer', 'season_year', 'season_term', 'category', 'gender']) {
      expect(request?.searchParams.get(name), name).toBeTruthy();
    }
  });

  test('newest first is in the address and the request, shuffled is the default and leaves it', async ({
    page,
  }) => {
    const seen = watch(page);
    await page.goto('/');
    await expect(page.locator('.shot')).toHaveCount(10);
    expect(lastTo(seen, '/api/images')?.search).toBe('');

    await line(page).getByRole('button', { name: 'shuffled' }).click();
    await panel(page, 'Order').getByRole('button', { name: 'Newest Season first' }).click();
    await expect(page).toHaveURL('/?order=newest');
    await expect(line(page).locator('.sentence')).toHaveText('Runway images, newest Season first.');
    await expect(page.locator('.shot')).toHaveCount(10);
    expect(lastTo(seen, '/api/images')?.searchParams.get('order')).toBe('newest');

    await line(page).getByRole('button', { name: 'newest Season first' }).click();
    await panel(page, 'Order').getByRole('button', { name: 'Shuffled' }).click();
    await expect(page).toHaveURL('/');
  });

  test('reload, Back and a bookmark keep the order and the filters', async ({ page }) => {
    await page.goto('/?gender=women&order=newest&kind=all');
    const sentence = line(page).locator('.sentence');
    await expect(sentence).toHaveText('Images of every kind, Women, newest Season first.');

    await page.reload();
    await expect(sentence).toHaveText('Images of every kind, Women, newest Season first.');

    await line(page).getByRole('button', { name: 'Women', exact: true }).click();
    await panel(page, 'Women or men').getByRole('button', { name: 'Men', exact: true }).click();
    await expect(page).toHaveURL(/gender=men/);
    await expect(sentence).toHaveText('Images of every kind, Men, newest Season first.');

    await page.goBack();
    await expect(page).toHaveURL(/gender=women/);
    await expect(sentence).toHaveText('Images of every kind, Women, newest Season first.');
    await page.goForward();
    await expect(sentence).toHaveText('Images of every kind, Men, newest Season first.');
  });

  test('a Designer or City in the address is named, not left as a number', async ({ page }) => {
    const [designer] = await items(page, '/api/designers');
    const [city] = await items(page, '/api/cities');
    await page.goto(`/?designer=${designer.id}&city=${city.id}`);
    await expect(line(page).locator('.sentence')).toHaveText(
      `Runway images by ${designer.name}, shown in ${city.name}, shuffled.`,
    );
  });

  test('changing a filter starts the list again from its first page', async ({ page }) => {
    /** @type {URL[]} */
    const asked = [];
    await page.route(/\/api\/images(\?|$)/, async (route) => {
      const url = new URL(route.request().url());
      asked.push(url);
      // A cursor after the first page, so a restart is a request without one.
      return route.fulfill({
        json: { items: [], next_cursor: url.searchParams.get('cursor') ? null : 'more' },
      });
    });
    await page.goto('/');
    await expect.poll(() => asked.length).toBeGreaterThan(1);
    await line(page).getByRole('button', { name: 'shuffled' }).click();
    await panel(page, 'Order').getByRole('button', { name: 'Newest Season first' }).click();
    await expect
      .poll(() => asked.some((url) => url.searchParams.get('order') === 'newest'))
      .toBe(true);
    const first = asked.find((url) => url.searchParams.get('order') === 'newest');
    expect(first?.searchParams.get('cursor')).toBeNull();
  });

  test('no request carries an empty parameter', async ({ page }) => {
    const seen = watch(page);
    await page.goto('/?designer=&category=&order=newest');
    await expect(page.locator('.shot').first()).toBeVisible();
    await line(page).getByRole('button', { name: 'Designer', exact: true }).click();
    await panel(page, 'Designer').getByRole('button', { name: 'Any Designer' }).waitFor();
    await panel(page, 'Designer').getByRole('button', { name: 'Close' }).click();
    await line(page).getByRole('button', { name: 'Season', exact: true }).click();
    await panel(page, 'Season').getByRole('button', { name: 'Every Season' }).waitFor();
    await panel(page, 'Season').getByRole('button', { name: 'Close' }).click();

    expect(seen.length).toBeGreaterThan(3);
    for (const url of seen) {
      for (const [name, value] of url.searchParams) {
        expect(value, `${name} in ${url.pathname}${url.search}`).not.toBe('');
      }
    }
    // The empty ones in the address were left out of the Feed's own request.
    expect(lastTo(seen, '/api/images')?.search).toBe('?order=newest');
  });

  test('a list that is not what the API promises is said, not drawn as undefined', async ({
    page,
  }) => {
    await page.route(/\/api\/(cities|seasons|designers)(\?|$)/, (route) =>
      route.fulfill({ json: { items: [{ id: 1 }] } }),
    );
    await page.goto('/');
    await expect(page.locator('.shot')).toHaveCount(10);
    // City and Season say so on the status line instead of opening a panel of nonsense.
    const wrong = page.getByText('Something went wrong on the site.');
    for (const name of ['City', 'Season']) {
      await line(page).getByRole('button', { name, exact: true }).click();
      await expect(wrong).toBeVisible();
      await expect(panel(page, name)).toHaveCount(0);
    }
    // The Designer panel says so where its list would be.
    await line(page).getByRole('button', { name: 'Designer', exact: true }).click();
    await expect(
      panel(page, 'Designer').getByText('Something went wrong on the site.'),
    ).toBeVisible();
    await expect(page.getByText('undefined')).toHaveCount(0);
  });

  test('a wrong order says the link is wrong and offers the Feed without it', async ({ page }) => {
    await page.goto('/?order=nope');
    await expect(page.getByText('This link is wrong')).toBeVisible();
    await page.getByRole('link', { name: 'Open the Feed without it' }).click();
    await expect(page).toHaveURL('/');
    await expect(page.locator('.shot')).toHaveCount(10);
  });

  test('a wrong filter says the link is wrong and offers the Feed without it', async ({ page }) => {
    await page.goto('/?kind=nope');
    await expect(page.getByText('This link is wrong')).toBeVisible();
    // The line still reads, and can change the filter.
    await expect(line(page).getByRole('button', { name: 'nope images' })).toBeVisible();
    await page.getByRole('link', { name: 'Open the Feed without it' }).click();
    await expect(page).toHaveURL('/');
    await expect(page.locator('.shot')).toHaveCount(10);
  });

  test('the filters work by keyboard, and the focus comes back to the phrase', async ({ page }) => {
    await expect(page.locator('.shot')).toHaveCount(10);
    const gender = line(page).getByRole('button', { name: 'Women or men' });
    await gender.focus();
    await page.keyboard.press('Enter');
    await expect(panel(page, 'Women or men')).toBeVisible();
    // The focus is inside the panel, on its first choice.
    await expect(panel(page, 'Women or men').getByRole('button', { name: 'Both' })).toBeFocused();

    // Escape closes it with nothing chosen, and the focus is back on the phrase.
    await page.keyboard.press('Escape');
    await expect(panel(page, 'Women or men')).toHaveCount(0);
    await expect(gender).toBeFocused();
    await expect(page).toHaveURL('/');

    // Choose with Tab and Enter: the address changes and the focus is on the phrase again.
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await expect(panel(page, 'Women or men').getByRole('button', { name: 'Women' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL('/?gender=women');
    await expect(line(page).getByRole('button', { name: 'Women', exact: true })).toBeFocused();

    // The Designer panel: type, Enter picks the closest match.
    await line(page).getByRole('button', { name: 'Designer', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(panel(page, 'Designer').getByLabel('Find a Designer')).toBeFocused();
    const [designer] = await items(page, '/api/designers');
    await page.keyboard.type(designer.name);
    await expect(
      panel(page, 'Designer').getByRole('button', { name: designer.name }).first(),
    ).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`designer=${designer.id}`));
    await expect(line(page).getByRole('button', { name: `by ${designer.name}` })).toBeFocused();
  });

  test('a panel fits a 360 px screen and chooses by touch', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto('/');
    await expect(page.locator('.shot')).toHaveCount(10);
    await line(page).getByRole('button', { name: 'City', exact: true }).click();
    const city = panel(page, 'City');
    await expect(city).toBeVisible();
    const box = await city.boundingBox();
    expect(box?.x).toBe(0);
    expect(box?.width).toBeLessThanOrEqual(360);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
    await city.getByRole('button', { name: 'Every City' }).click();
    await expect(city).toHaveCount(0);

    // The line fits the width too.
    const dock = page.getByRole('navigation', { name: 'Places' });
    const dockBox = await dock.boundingBox();
    expect(dockBox?.x).toBeGreaterThanOrEqual(0);
    expect((dockBox?.x ?? 0) + (dockBox?.width ?? 0)).toBeLessThanOrEqual(360);
  });
});
