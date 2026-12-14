// The API client, driven through the browser: the page imports the module the
// UI itself uses, and the network is answered by the test where the real
// stack cannot fail on demand.

import { expect, test } from '@playwright/test';

/**
 * Calls the UI's own `api` in the page, and returns what it resolved or threw.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} method
 * @param {string} path
 * @param {object} [options]
 */
function call(page, method, path, options) {
  return page.evaluate(
    async ({ method, path, options }) => {
      const { api, ApiError } = /** @type {typeof import('../../ui/js/api.js')} */ (
        await import(/** @type {string} */ ('/js/api.js'))
      );
      try {
        return { ok: await api(method, path, options) };
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        const { name, status, code, message, guidance, retryAfter } = error;
        return { failed: { name, status, code, message, guidance, retryAfter } };
      }
    },
    { method, path, options },
  );
}

test.describe('the API client', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/sign-in');
  });

  test('sends only the parameters that are set', async ({ page }) => {
    /** @type {string[]} */
    const seen = [];
    await page.route('**/api/images**', (route) => {
      seen.push(route.request().url());
      return route.fulfill({ json: { items: [], next_cursor: null } });
    });

    await call(page, 'GET', '/images', {
      query: { order: '', cursor: null, designer: undefined, category: 'swim', city: 3, kind: 0 },
    });
    await call(page, 'GET', '/images', { query: { order: '', cursor: '' } });

    expect(seen.map((url) => new URL(url).search)).toEqual(['?category=swim&city=3&kind=0', '']);
  });

  test('sends a body as JSON', async ({ page }) => {
    /** @type {{ type: string | undefined, body: string | null }[]} */
    const seen = [];
    await page.route('**/api/boards', (route) => {
      const request = route.request();
      seen.push({ type: request.headers()['content-type'], body: request.postData() });
      return route.fulfill({ status: 201, json: { id: 1, name: 'Tailoring' } });
    });

    const result = await call(page, 'POST', '/boards', { body: { name: 'Tailoring' } });

    expect(result.ok).toEqual({ id: 1, name: 'Tailoring' });
    expect(seen).toEqual([{ type: 'application/json', body: '{"name":"Tailoring"}' }]);
  });

  test('turns an API failure into one typed error', async ({ page }) => {
    await page.route('**/api/likes', (route) =>
      route.fulfill({
        status: 429,
        headers: { 'retry-after': '42' },
        json: { error: { code: 'too_many_requests', message: 'slow down' } },
      }),
    );
    expect((await call(page, 'GET', '/likes')).failed).toEqual({
      name: 'ApiError',
      status: 429,
      code: 'too_many_requests',
      message: 'slow down',
      retryAfter: 42,
    });

    await page.route('**/api/boards', (route) =>
      route.fulfill({
        status: 422,
        json: {
          error: {
            code: 'password_too_common',
            message: 'too common',
            guidance: 'Use a long one.',
          },
        },
      }),
    );
    const refused = (await call(page, 'POST', '/boards', { body: {} })).failed;
    expect(refused).toMatchObject({
      status: 422,
      code: 'password_too_common',
      guidance: 'Use a long one.',
    });
  });

  test('turns a failure with no JSON body into the same error', async ({ page }) => {
    await page.route('**/api/likes', (route) =>
      route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' }),
    );
    expect((await call(page, 'GET', '/likes')).failed).toMatchObject({
      name: 'ApiError',
      status: 502,
      code: 'internal',
      retryAfter: 0,
    });
  });

  test('offline is its own case', async ({ page }) => {
    await page.route('**/api/likes', (route) => route.abort());
    expect((await call(page, 'GET', '/likes')).failed).toMatchObject({
      name: 'ApiError',
      status: 0,
      code: 'offline',
    });
  });

  test('a success that is not JSON is an error, not an empty answer', async ({ page }) => {
    await page.route('**/api/likes', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Welcome</h1>' }),
    );
    expect((await call(page, 'GET', '/likes')).failed).toMatchObject({
      name: 'ApiError',
      status: 200,
      code: 'internal',
    });
  });

  test('a request that never answers fails at its deadline', async ({ page }) => {
    await page.route('**/api/likes', () => new Promise(() => {}));
    expect((await call(page, 'GET', '/likes', { timeoutMs: 300 })).failed).toMatchObject({
      name: 'ApiError',
      status: 0,
      code: 'timeout',
    });
  });

  test('a caller can give up a request with its signal', async ({ page }) => {
    await page.route('**/api/likes', () => new Promise(() => {}));
    const result = await page.evaluate(async () => {
      const { api, ApiError } = /** @type {typeof import('../../ui/js/api.js')} */ (
        await import(/** @type {string} */ ('/js/api.js'))
      );
      const controller = new AbortController();
      const pending = api('GET', '/likes', { signal: controller.signal });
      controller.abort();
      try {
        await pending;
        return null;
      } catch (error) {
        return error instanceof ApiError ? error.code : String(error);
      }
    });
    expect(result).toBe('aborted');
  });

  test('an answer of 204 has no body', async ({ page }) => {
    await page.route('**/api/images/1/like', (route) => route.fulfill({ status: 204 }));
    expect(await call(page, 'PUT', '/images/1/like')).toEqual({ ok: null });
  });
});
