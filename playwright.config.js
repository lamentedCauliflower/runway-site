import { defineConfig, devices } from '@playwright/test';
import { need } from './tests/ui/env.js';

// The suite drives the real stack that `devenv test` starts (or `devenv up`):
// runway-api, the sample catalogue, Mailpit and the site, in Firefox only, since
// the session cookie is `__Host-` and `Secure`, which only Firefox keeps on
// `http://localhost`.
const baseURL = need('RUNWAY_SITE_TEST_URL', 'http://localhost:8082');

export default defineConfig({
  testDir: 'tests/ui',
  fullyParallel: true,
  workers: 4,
  retries: 0,
  reporter: [['list']],
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: { baseURL, trace: 'off' },
  projects: [
    // Every file but the phone walk, on a desktop.
    {
      name: 'firefox',
      testMatch: '*.test.js',
      testIgnore: 'phone.test.js',
      use: { ...devices['Desktop Firefox'] },
    },
    // The phone walk: 360 × 800 by touch. Firefox has no mobile emulation, so it
    // is the viewport and touch that make the phone.
    {
      name: 'phone',
      testMatch: 'phone.test.js',
      use: { ...devices['Desktop Firefox'], viewport: { width: 360, height: 800 }, hasTouch: true },
    },
  ],
});
