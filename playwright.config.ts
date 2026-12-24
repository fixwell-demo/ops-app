import { defineConfig } from '@playwright/test';
import { SENTINEL_ENV } from './e2e/sentinels';

// Set to test an app that is already running, such as the container. No server is started then.
const external = process.env.PLAYWRIGHT_BASE_URL;
const baseURL = external || 'http://localhost:3100';
// Plain HTTP against the inbound webhook and Storage: no viewport matters, so they run once.
const apiTests = ['**/webhook.spec.ts', '**/job-files-api.spec.ts'];

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL, browserName: 'chromium', trace: 'retain-on-failure' },
  projects: [
    { name: 'api', testMatch: apiTests },
    { name: 'desktop', testIgnore: apiTests, use: { viewport: { width: 1280, height: 800 } } },
    {
      name: 'phone',
      testIgnore: apiTests,
      use: { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true },
    },
  ],
  // The production build, so the tests see the real Content-Security-Policy.
  webServer: external
    ? undefined
    : {
        command: 'npm run build && npm run start',
        url: baseURL,
        // A server already running would not have the sentinel values the tests look for.
        reuseExistingServer: false,
        env: SENTINEL_ENV,
        timeout: 180_000,
      },
});
