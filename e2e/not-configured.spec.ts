// An app without Supabase settings. It is not the one the suite starts, so this runs only
// against a server named by PLAYWRIGHT_BASE_URL that was started without them. In CI the
// `build` job runs it against the image; in the `e2e` job, whose app is configured, it is
// skipped on purpose.
import { expect, test } from './fixtures';

test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'needs a server started without Supabase settings');

test('the login page says the database is not connected and offers no sign-in', async ({
  page,
}) => {
  const response = await page.goto('/login');

  expect(response?.status()).toBe(200);
  expect(response?.headers()['content-security-policy']).toContain("connect-src 'self';");
  await expect(
    page.getByText("The demo's database is not connected yet. Sign-in will work once it is."),
  ).toBeVisible();
  await expect(page.getByText('Fictional company, demo data')).toBeVisible();
  await expect(page.locator('form')).toHaveCount(0);
  await expect(page.getByRole('button')).toHaveCount(0);
});

for (const path of ['/approvals', '/board', '/inquiries', '/jobs']) {
  test(`${path} answers 503`, async ({ request }) => {
    const response = await request.get(path, { maxRedirects: 0 });

    expect(response.status()).toBe(503);
    expect(response.headers()['content-security-policy']).toContain("connect-src 'self';");
    expect(await response.text()).toContain("The demo's database is not connected yet.");
  });
}

test('the isolation page offers no check and the run log is empty', async ({ page, request }) => {
  await page.goto('/demo/rls');
  await expect(page.getByText("The demo's database is not connected yet.")).toBeVisible();
  await expect(page.getByRole('button')).toHaveCount(0);

  const response = await request.get('/demo/runs?skill=supabase-rls');
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toBe('no-store');
  expect(await response.json()).toEqual({ skill: 'supabase-rls', runs: [] });
});
