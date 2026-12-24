import { expect, test } from '@playwright/test';

test('a demo login opens the app, and signing out closes it', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in as fixwell.dispatcher@example.com' }).click();

  await expect(page).toHaveURL('/inquiries');
  await expect(page.getByText('Fixwell Home Services')).toBeVisible();
  await expect(page.getByText('Theo Marsh')).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/login');

  await page.goto('/jobs');
  await expect(page).toHaveURL('/login?next=%2Fjobs');
});
