import { createHash } from 'node:crypto';
import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';

export { expect, type Page } from '@playwright/test';

// Addresses a test has declared to be missing, so that the browser's own message about
// them is not taken for a fault.
const missing = new WeakMap<BrowserContext, Set<string>>();

/** Opens a page that must answer 404. */
export async function gotoNotFound(page: Page, path: string): Promise<void> {
  const context = page.context();
  const declared = missing.get(context) ?? new Set<string>();
  missing.set(context, declared);
  declared.add(new URL(path, test.info().project.use.baseURL).href);

  const response = await page.goto(path);
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
}

/** A made-up address in a /64 of its own, which is what the limits count IPv6 callers by. */
function addressFor(testId: string): string {
  const hex = createHash('sha256').update(testId).digest('hex');
  return `fd00:${hex.slice(0, 4)}:${hex.slice(4, 8)}:${hex.slice(8, 12)}::1`;
}

// What went wrong in a browser is added to `errors`; CSP violations are console errors.
function watch(context: BrowserContext, errors: string[]): void {
  context.on('console', (message) => {
    if (message.type() !== 'error') return;
    const { url } = message.location();
    if (message.text().includes('status of 404') && missing.get(context)?.has(url)) return;
    errors.push(`${message.text()} (${url})`);
  });
  context.on('weberror', (webError) => errors.push(webError.error().message));
}

type Fixtures = {
  browserErrors: string[];
  /** A page in one more browser of its own, watched and closed like the test's first one. */
  openSession: (name: string) => Promise<Page>;
};

export const test = base.extend<Fixtures>({
  // Sign-ins and session refreshes are limited per client address. Every test counts as a client
  // of its own, so that the suite does not use up one shared allowance.
  extraHTTPHeaders: async ({ extraHTTPHeaders }, provide, testInfo) => {
    await provide({ ...extraHTTPHeaders, 'x-forwarded-for': addressFor(testInfo.testId) });
  },

  // Fails a test if anything went wrong in the browser.
  browserErrors: [
    async ({ context }, provide) => {
      const errors: string[] = [];
      watch(context, errors);

      await provide(errors);

      expect(errors, 'errors in the browser').toEqual([]);
    },
    { auto: true },
  ],

  openSession: async ({ browser, browserErrors, extraHTTPHeaders }, provide, testInfo) => {
    const contexts: BrowserContext[] = [];

    await provide(async (name) => {
      // The other options of the project (viewport, base URL) apply to it by themselves.
      const context = await browser.newContext({
        extraHTTPHeaders: {
          ...extraHTTPHeaders,
          'x-forwarded-for': addressFor(`${testInfo.testId} ${name}`),
        },
      });
      contexts.push(context);
      watch(context, browserErrors);
      return context.newPage();
    });

    await Promise.all(contexts.map((context) => context.close()));
  },
});
