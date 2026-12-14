import { defineConfig, devices } from '@playwright/test';
import { need } from './tests/ui/env.js';

// The suite drives the real stack that `devenv test` starts (or `devenv up`):
// runway-api, the sample catalogue, Mailpit and the site, in Firefox only, since
// the session cookie is `__Host-` and `Secure`, which only Firefox keeps on
// `http://localhost`.
const baseURL = need('RUNWAY_SITE_TEST_URL', 'http://localhost:8082');

export default defineConfig({
  testDir: 'tests/ui',
  testMatch: '*.test.js',
  fullyParallel: true,
  workers: 4,
  retries: 0,
  reporter: [['list']],
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: { baseURL, trace: 'off' },
  projects: [{ name: 'firefox', use: { ...devices['Desktop Firefox'] } }],
});
