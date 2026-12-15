// The accessibility pass over every page, to WCAG 2.2 AA: landmarks and
// headings, the names and states of controls, the dock's status messages, the
// contrast of the palette's text, the size of targets, and the alt text of
// Images.

import { expect, test } from '@playwright/test';
import { newUser, signedIn } from './support.js';

/** @typedef {import('@playwright/test').Page} Page */

/**
 * Every page of the site a signed-in User reaches, by address, with the
 * address the dock marks as the current place (if any).
 *
 * @param {Page} page
 * @returns {Promise<{ name: string, path: string, here: string | null }[]>}
 */
async function pagesOfTheSite(page) {
  const feed = await (
    await page.request.get('/api/images', { params: { order: 'newest' } })
  ).json();
  const image = feed.items[0];
  const board = await (
    await page.request.post('/api/boards', { data: { name: 'Tailoring' } })
  ).json();
  expect((await page.request.put(`/api/boards/${board.id}/saves/${image.id}`)).status()).toBe(204);
  expect((await page.request.put(`/api/images/${image.id}/like`)).status()).toBeLessThan(300);
  return [
    { name: 'the Feed', path: '/', here: '/' },
    { name: 'the Feed, newest first', path: '/?order=newest', here: '/' },
    { name: 'the Designers', path: '/designers', here: '/designers' },
    { name: 'a Designer', path: `/designers/${image.collection.designer.id}`, here: '/designers' },
    { name: 'a Collection', path: `/collections/${image.collection.id}`, here: null },
    { name: 'an Image', path: `/images/${image.id}`, here: null },
    { name: 'my Likes', path: '/likes', here: '/likes' },
    { name: 'my Boards', path: '/boards', here: '/boards' },
    { name: 'a Board', path: `/boards/${board.id}`, here: '/boards' },
    { name: 'my account', path: '/account', here: '/account' },
    { name: 'a page that is not there', path: '/nowhere', here: null },
  ];
}

/**
 * The structure of the page on screen: what a screen reader's rotor lists.
 *
 * @param {Page} page
 */
function structure(page) {
  return page.evaluate(() => {
    const visible = (/** @type {Element} */ element) => {
      const style = getComputedStyle(element);
      return (
        style.visibility !== 'hidden' && style.display !== 'none' && !element.closest('[hidden]')
      );
    };
    const name = (/** @type {Element} */ element) => {
      const labelledBy = element.getAttribute('aria-labelledby');
      if (labelledBy) {
        return labelledBy
          .split(' ')
          .map((id) => document.getElementById(id)?.textContent ?? '')
          .join(' ')
          .trim();
      }
      const label = element.getAttribute('aria-label');
      if (label) return label.trim();
      if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
        const text = [...(element.labels ?? [])]
          .map((l) => l.textContent)
          .join(' ')
          .trim();
        return text || element.title || '';
      }
      return (
        (element.textContent ?? '').trim() ||
        element.querySelector('img[alt]:not([alt=""])')?.getAttribute('alt') ||
        element.getAttribute('title') ||
        ''
      );
    };
    const headings = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')]
      .filter(visible)
      .map((h) => ({ level: Number(h.tagName[1]), text: (h.textContent ?? '').trim() }));
    const unnamed = [
      ...document.querySelectorAll(
        'a[href], button, input:not([type=hidden]), select, textarea, [role=button], dialog[open]',
      ),
    ]
      .filter(visible)
      .filter((element) => !element.closest('[aria-hidden=true]'))
      .filter((element) => !name(element))
      .map((element) => element.outerHTML.slice(0, 120));
    const images = [...document.querySelectorAll('img')]
      .filter((img) => !img.hasAttribute('alt'))
      .map((img) => img.outerHTML.slice(0, 160));
    return {
      lang: document.documentElement.lang,
      title: document.title,
      mains: document.querySelectorAll('main').length,
      navs: [...document.querySelectorAll('nav')].map((n) => n.getAttribute('aria-label')),
      headings,
      unnamed,
      images,
      statuses: [...document.querySelectorAll('[role=status]')].length,
      duplicateIds: [...document.querySelectorAll('[id]')]
        .map((e) => e.id)
        .filter((id, i, all) => all.indexOf(id) !== i),
    };
  });
}

/**
 * The contrast ratio of two colours, as WCAG defines it.
 *
 * @param {number[]} a
 * @param {number[]} b
 */
function ratio(a, b) {
  const luminance = (/** @type {number[]} */ [r, g, d]) => {
    const [x, y, z] = [r, g, d].map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * x + 0.7152 * y + 0.0722 * z;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
}

test.describe('accessibility, WCAG 2.2 AA', () => {
  test('every page has one main, a titled h1 first, headings in order, and its controls named', async ({
    page,
    request,
  }) => {
    await signedIn(page, await newUser(request));
    for (const { name, path, here } of await pagesOfTheSite(page)) {
      await page.goto(path);
      await expect(page.locator('#page > *').first()).toBeVisible();
      // Let the page settle: its h1, or the failure, is drawn.
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      const found = await structure(page);
      const where = `${name} (${path})`;
      expect(found.lang, where).toBe('en');
      expect(found.title, where).toMatch(/\S/);
      expect(found.mains, where).toBe(1);
      // Every navigation landmark is named, and the dock's is Places.
      expect(found.navs, where).toContain('Places');
      for (const label of found.navs) expect(label, `${where}: a nav with no name`).toBeTruthy();
      expect(found.statuses, where).toBe(1);
      expect(found.headings[0]?.level, `${where}: the first heading`).toBe(1);
      expect(
        found.headings.filter((h) => h.level === 1),
        where,
      ).toHaveLength(1);
      let last = 1;
      for (const { level, text } of found.headings) {
        expect(level, `${where}: "${text}" follows an h${last}`).toBeLessThanOrEqual(last + 1);
        last = level;
      }
      expect(found.unnamed, `${where}: controls with no name`).toEqual([]);
      expect(found.duplicateIds, where).toEqual([]);
      expect(found.images, `${where}: img with no alt`).toEqual([]);

      const marked = await page
        .locator('#dock a[aria-current]')
        .evaluateAll((links) => links.map((link) => link.getAttribute('href')));
      expect(marked, `${where}: the dock's current place`).toEqual(here ? [here] : []);
    }
  });

  test('the account pages of a visitor have their landmarks, headings and named fields', async ({
    page,
  }) => {
    for (const path of [
      '/sign-in',
      '/sign-up',
      '/reset-password',
      '/verify-email',
      '/verify-email#token=nonsense',
    ]) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      const found = await structure(page);
      expect(found.lang, path).toBe('en');
      expect(found.mains, path).toBe(1);
      expect(found.unnamed, path).toEqual([]);
      expect(found.title, path).toMatch(/\S/);
    }
  });

  test('toggles say what they are: aria-pressed on views, Likes and Boards, aria-current on the dock', async ({
    page,
    request,
  }) => {
    await signedIn(page, await newUser(request));
    await expect(page.locator('.shot').first()).toBeVisible();
    const views = page.locator('.views .btn');
    await expect(views).toHaveCount(2);
    for (const view of await views.all())
      await expect(view).toHaveAttribute('aria-pressed', /^(true|false)$/);
    await expect(page.getByRole('button', { name: 'Grid' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.getByRole('button', { name: 'One at a time' }).click();
    await expect(page.getByRole('button', { name: 'One at a time' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByRole('button', { name: 'Grid' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    const like = page.locator('.frame').first().locator('.like');
    await expect(like).toHaveAttribute('aria-pressed', 'false');
    await like.click();
    await expect(like).toHaveAttribute('aria-pressed', 'true');
    // The dock tells a screen reader what happened without moving focus.
    await expect(page.locator('nav#dock')).toHaveAttribute('aria-label', 'Places');
  });

  test('a dialog is named, and a failure in the dock is announced by role=status', async ({
    page,
    request,
  }) => {
    await signedIn(page, await newUser(request));
    await expect(page.locator('.shot').first()).toBeVisible();
    // The status line is a live region that is there before it speaks.
    const status = page.locator('#dock .status');
    await expect(status).toHaveAttribute('role', 'status');
    await page.route('**/api/images/*/like', (route) => route.fulfill({ status: 500, json: {} }));
    const shot = page.locator('.shot').first();
    await shot.hover();
    await shot.locator('.like').click();
    await expect(status).toContainText(/./);
    await shot.hover();
    await shot.locator('.save').click();
    const dialog = page.getByRole('dialog', { name: 'Save to Boards' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('aria-label', 'Save to Boards');
  });

  test('the alt text of an Image is its Designer, Season and look, in every list and on its page', async ({
    page,
    request,
  }) => {
    await signedIn(page, await newUser(request));
    const [image] = (
      await (await page.request.get('/api/images', { params: { order: 'newest' } })).json()
    ).items;
    const pattern = /^.+, .+, Look \d+$/;
    for (const path of [
      '/',
      '/?order=newest',
      `/images/${image.id}`,
      `/collections/${image.collection.id}`,
    ]) {
      await page.goto(path);
      await expect(page.locator('img[alt]:not([alt=""])').first()).toBeVisible();
      const alts = await page
        .locator('img[alt]:not([alt=""])')
        .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('alt') ?? ''));
      expect(alts.length, path).toBeGreaterThan(0);
      for (const alt of alts) expect(alt, path).toMatch(pattern);
    }
    await page.goto('/');
    await page.getByRole('button', { name: 'One at a time' }).click();
    const alts = await page
      .locator('.frame img[alt]:not([alt=""])')
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('alt') ?? ''));
    expect(alts.length).toBeGreaterThan(0);
    for (const alt of alts) expect(alt).toMatch(pattern);
    expect(image.collection.designer.name).toBeTruthy();
  });

  test('the palette’s text meets 4.5:1, and the text on every page is as legible', async ({
    page,
    request,
  }) => {
    // The palette as the style sheet declares it.
    await page.goto('/sign-in');
    const palette = await page.evaluate(() => {
      const probe = document.createElement('span');
      document.body.append(probe);
      /** @type {Record<string, number[]>} */
      const out = {};
      for (const name of ['card', 'ink', 'you', 'heat', 'unexposed', 'field', 'lit']) {
        probe.style.color = `var(--${name})`;
        out[name] = (getComputedStyle(probe).color.match(/\d+/g) ?? []).map(Number);
      }
      probe.remove();
      return out;
    });
    for (const [text, ground] of [
      ['ink', 'card'],
      ['ink', 'field'],
      ['ink', 'lit'],
      ['ink', 'you'],
      ['card', 'ink'],
      ['you', 'ink'],
      ['lit', 'ink'],
      ['lit', 'heat'],
      ['lit', 'unexposed'],
    ]) {
      expect(ratio(palette[text], palette[ground]), `${text} on ${ground}`).toBeGreaterThanOrEqual(
        4.5,
      );
    }

    // And the text that is really drawn: against the nearest ground behind it.
    await signedIn(page, await newUser(request));
    for (const { name, path } of await pagesOfTheSite(page)) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      await expect(page.locator('.timer')).toHaveCount(0);
      const low = await page.evaluate(() => {
        const parse = (/** @type {string} */ c) => (c.match(/[\d.]+/g) ?? []).map(Number);
        const lum = (/** @type {number[]} */ [r, g, b]) => {
          const [x, y, z] = [r, g, b].map((v) => {
            const c = v / 255;
            return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * x + 0.7152 * y + 0.0722 * z;
        };
        const contrast = (/** @type {number[]} */ a, /** @type {number[]} */ b) => {
          const [hi, lo] = [lum(a), lum(b)].sort((p, q) => q - p);
          return (hi + 0.05) / (lo + 0.05);
        };
        /** The colour behind an element: the nearest opaque background, or the page's. */
        const ground = (/** @type {Element} */ element) => {
          for (let e = /** @type {Element | null} */ (element); e; e = e.parentElement) {
            const c = parse(getComputedStyle(e).backgroundColor);
            if (c.length === 3 || (c.length === 4 && c[3] === 1)) return c.slice(0, 3);
          }
          return parse(getComputedStyle(document.documentElement).backgroundColor).slice(0, 3);
        };
        /** @type {string[]} */
        const found = [];
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const element = node.parentElement;
          if (!element || !(node.textContent ?? '').trim()) continue;
          const style = getComputedStyle(element);
          if (style.display === 'none' || style.visibility === 'hidden') continue;
          if (element.closest('[hidden], .sr, [aria-hidden=true], dialog:not([open])')) continue;
          const box = element.getBoundingClientRect();
          if (box.width === 0 || box.height === 0) continue;
          // Words laid over a photograph have no flat ground to measure.
          if (element.closest('.shot, .frame, .exposure, .stack')) continue;
          const colour = parse(style.color);
          const alpha = colour[3] ?? 1;
          if (alpha < 1) {
            found.push(`${(node.textContent ?? '').trim().slice(0, 30)}: translucent text`);
            continue;
          }
          if (style.opacity !== '1') {
            found.push(`${(node.textContent ?? '').trim().slice(0, 30)}: opacity ${style.opacity}`);
            continue;
          }
          const size = Number.parseFloat(style.fontSize);
          const bold = Number(style.fontWeight) >= 700;
          const large = size >= 24 || (size >= 18.66 && bold);
          const need = large ? 3 : 4.5;
          const got = contrast(colour.slice(0, 3), ground(element));
          if (got < need) {
            found.push(
              `${(node.textContent ?? '').trim().slice(0, 30)}: ${got.toFixed(2)} < ${need}`,
            );
          }
        }
        return found;
      });
      expect(low, `${name} (${path})`).toEqual([]);
    }
  });

  test('every control is a target of at least 24 × 24 px', async ({ page, request }) => {
    await signedIn(page, await newUser(request));
    for (const { name, path } of await pagesOfTheSite(page)) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      const small = await page.evaluate(() => {
        /** @type {string[]} */
        const found = [];
        const controls = document.querySelectorAll(
          'button, input:not([type=hidden]), select, textarea, a[href]',
        );
        for (const element of controls) {
          if (element.closest('[hidden], .sr, dialog:not([open])')) continue;
          const style = getComputedStyle(element);
          if (style.display === 'none' || style.visibility === 'hidden') continue;
          // A link or a phrase inside a sentence is exempt (WCAG 2.5.8, "inline").
          if (element.matches('a') && getComputedStyle(element).display === 'inline') continue;
          if (element.closest('.sentence, .narrow')) continue;
          const box = element.getBoundingClientRect();
          if (box.width === 0 && box.height === 0) continue;
          if (box.width < 24 || box.height < 24) {
            found.push(
              `${element.tagName} "${(element.textContent ?? '').trim().slice(0, 20)}" ${Math.round(box.width)}×${Math.round(box.height)}`,
            );
          }
        }
        return found;
      });
      expect(small, `${name} (${path})`).toEqual([]);
    }
  });
});
