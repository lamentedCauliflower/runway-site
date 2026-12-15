// The test helper that Hides an Image through runway's Admin Console API, which
// the later tickets use to reach the Hidden states.

import { expect, test } from '@playwright/test';
import { newUser, setImageHidden, signedIn } from './support.js';

test('a Hidden Image answers 404 until it is unhidden', async ({ page, request }) => {
  const user = await newUser(request);
  await signedIn(page, user);

  const feed = await page.request.get('/api/images', { params: { kind: 'all' } });
  const [image] = (await feed.json()).items;
  expect((await page.request.get(`/api/images/${image.id}`)).status()).toBe(200);

  await setImageHidden(request, image.id, true);
  try {
    expect((await page.request.get(`/api/images/${image.id}`)).status()).toBe(404);
  } finally {
    await setImageHidden(request, image.id, false);
  }
  expect((await page.request.get(`/api/images/${image.id}`)).status()).toBe(200);
});
