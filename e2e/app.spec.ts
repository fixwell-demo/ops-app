import { expect, test, type Page } from '@playwright/test';

// Customers of the other company in supabase/seed.sql.
const HARBOURLINE_CUSTOMERS = [
  'Beatrix Sollen',
  'Callum Reyes',
  'Saoirse Lind',
  'Emeric Vale',
  'Tamsin Okoro',
  'Lucan Meyer',
  'Verity Shaw',
  'Anselm Duarte',
];

async function signInAs(page: Page, email: string, home: '/inquiries' | '/jobs') {
  await page.goto('/login');
  await page.getByRole('button', { name: `Sign in as ${email}` }).click();
  await expect(page).toHaveURL(home);
}

test('a manager sees the inquiries of their own company only', async ({ page }) => {
  await signInAs(page, 'fixwell.manager@example.com', '/inquiries');

  // Cards on a phone, table rows on a desktop: only one set is visible.
  const rows = page.getByTestId('record').filter({ visible: true });
  await expect.poll(() => rows.count()).toBeGreaterThanOrEqual(8);
  for (const customer of HARBOURLINE_CUSTOMERS) {
    await expect(page.getByRole('main')).not.toContainText(customer);
  }
});

test('a technician sees their jobs and no inquiries', async ({ page }) => {
  await signInAs(page, 'fixwell.tech1@example.com', '/jobs');

  await expect(page.getByRole('heading', { level: 1, name: 'My jobs' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Inquiries' })).toHaveCount(0);

  const response = await page.goto('/inquiries');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
});
