import { test as base } from '@playwright/test';

export { expect, type Page } from '@playwright/test';

// Sign-ins are limited per client address. Every test counts as a client of its own, so that
// the suite does not use up one shared allowance.
export const test = base.extend({
  extraHTTPHeaders: async ({ extraHTTPHeaders }, provide, testInfo) => {
    await provide({ ...extraHTTPHeaders, 'x-forwarded-for': testInfo.testId });
  },
});
