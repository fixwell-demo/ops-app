import { expect, gotoNotFound, test } from './fixtures';
import { expectScreen, jobTitles, records, SEED, signInAs } from './helpers';

const COMPANIES = [
  { own: 'fixwell', other: 'harbourline' },
  { own: 'harbourline', other: 'fixwell' },
] as const;

for (const { own, other } of COMPANIES) {
  test(`the ${own} manager's lists hold nothing of ${other}`, async ({ page }) => {
    await signInAs(page, `${own}.manager`);

    const lists = [
      {
        path: '/inquiries',
        heading: 'Inquiries',
        mine: SEED[own].customers,
        theirs: SEED[other].customers,
      },
      { path: '/jobs', heading: 'Jobs', mine: jobTitles(own), theirs: jobTitles(other) },
    ];
    for (const { path, heading, mine, theirs } of lists) {
      const response = await page.goto(path);
      await expectScreen(page, heading);
      for (const text of mine) {
        await expect(records(page).filter({ hasText: text }).first()).toBeVisible();
      }
      // Neither shown nor sent along unshown.
      const html = await response!.text();
      for (const text of theirs) {
        expect(html).not.toContain(text);
        await expect(page.getByRole('main')).not.toContainText(text);
      }
    }
  });

  test(`the ${own} manager can assign only ${own} technicians`, async ({ page }) => {
    await signInAs(page, `${own}.manager`);
    await page.goto(`/jobs/${SEED[own].jobId}`);

    await expect(page.getByLabel('Assignee').getByRole('option')).toHaveText([
      'Unassigned',
      ...[...SEED[own].technicians].sort(),
    ]);
  });

  test(`${other} records are not found by the ${own} manager`, async ({ page }) => {
    await signInAs(page, `${own}.manager`);

    const { inquiryId, jobId } = SEED[other];
    for (const [path, secret] of [
      [`/inquiries/${inquiryId}`, SEED[other].customers[0]],
      [`/jobs/${jobId}`, SEED[other].jobs.tech1[0]],
    ]) {
      await gotoNotFound(page, path);
      await expect(page.getByText('Fictional company, demo data')).toBeVisible();
      await expect(page.locator('body')).not.toContainText(secret);
    }
  });
}

test('the ids used for the cross-company checks do exist', async ({ page }) => {
  for (const { own } of COMPANIES) {
    await signInAs(page, `${own}.manager`);
    await page.goto(`/inquiries/${SEED[own].inquiryId}`);
    await expectScreen(page, SEED[own].customers[0]);
    await page.goto(`/jobs/${SEED[own].jobId}`);
    await expectScreen(page, SEED[own].jobs.tech1[0]);
    await page.context().clearCookies();
  }
});
