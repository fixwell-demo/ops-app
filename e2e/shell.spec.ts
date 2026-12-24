import { expect, test, type Page } from './fixtures';

async function signInAs(page: Page, email: string) {
  await page.goto('/login');
  await page.getByRole('button', { name: `Sign in as ${email}` }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

const oneMain = (page: Page) => expect(page.locator('main')).toHaveCount(1);

test('every page has exactly one main landmark', async ({ page }) => {
  for (const path of ['/', '/login', '/nope']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await oneMain(page);
  }

  await signInAs(page, 'fixwell.tech1@example.com');
  await page.goto('/inquiries');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await oneMain(page);

  await page.context().clearCookies();
  await signInAs(page, 'fixwell.manager@example.com');
  await page.goto('/inquiries/11111111-1111-4000-8000-000000000001');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await oneMain(page);
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(`with JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled });

    test('signing out works after the session is gone', async ({ page }) => {
      await signInAs(page, 'fixwell.dispatcher@example.com');
      await page.context().clearCookies();

      const posted = page.waitForResponse((response) => response.request().method() === 'POST');
      await page.getByRole('button', { name: 'Sign out' }).click();

      // The action answers itself: a redirect from the proxy would be a 307.
      expect((await posted).status()).not.toBe(307);
      await expect(page).toHaveURL('/login');
    });
  });
}
