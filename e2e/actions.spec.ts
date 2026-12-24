import type { Request } from '@playwright/test';
import { expect, gotoNotFound, test, type Page } from './fixtures';
import {
  confirmDelete,
  createInquiry,
  createJob,
  expectScreen,
  replay,
  signInAs,
  uniqueMarker,
} from './helpers';

/** What the delete control of the open page would send, stopped before it leaves. */
async function captureDelete(page: Page, what: 'inquiry' | 'job'): Promise<Request> {
  await page.route('**/*', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  );
  const posted = page.waitForRequest((request) => request.method() === 'POST');
  await confirmDelete(page, what);
  return posted;
}

for (const [what, a] of [
  ['inquiry', 'an inquiry'],
  ['job', 'a job'],
] as const) {
  test(`a dispatcher cannot delete ${a} by posting the manager's request`, async ({
    page,
    browser,
  }) => {
    const marker = uniqueMarker();
    const heading = what === 'inquiry' ? `${marker} Customer` : `${marker} Job`;

    // The manager's browser is a second one; its requests are stopped on purpose.
    const managerContext = await browser.newContext();
    const manager = await managerContext.newPage();
    await signInAs(manager, 'fixwell.manager');
    const inquiryPath = await createInquiry(manager, `${marker} Customer`);
    const path = what === 'inquiry' ? inquiryPath : await createJob(manager, heading);
    const request = await captureDelete(manager, what);

    await signInAs(page, 'fixwell.dispatcher');
    const refused = await replay(page, request);
    expect(refused.status()).toBe(200);
    expect(await refused.text()).toContain('Not allowed.');
    await page.goto(path);
    await expectScreen(page, heading);

    // The same request does delete when a manager sends it, so the refusal meant something.
    await manager.unrouteAll();
    await replay(manager, request);
    await gotoNotFound(page, path);

    if (what === 'job') {
      await manager.goto(inquiryPath);
      await confirmDelete(manager, 'inquiry');
      await expect(manager).toHaveURL('/inquiries');
    }
    await managerContext.close();
  });
}
