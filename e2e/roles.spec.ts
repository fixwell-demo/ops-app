import { expect, gotoNotFound, test } from './fixtures';
import { expectScreen, records, SEED, signInAs, type Account } from './helpers';

const SIGN_INS: { account: Account; heading: string; name: string; role: string }[] = [
  { account: 'fixwell.manager', heading: 'Inquiries', name: 'Priya Nolan', role: 'Manager' },
  { account: 'fixwell.dispatcher', heading: 'Inquiries', name: 'Theo Marsh', role: 'Dispatcher' },
  { account: 'fixwell.tech1', heading: 'My jobs', name: 'Sam Okafor', role: 'Technician' },
];

for (const { account, heading, name, role } of SIGN_INS) {
  test(`${role.toLowerCase()} signs in from the demo panel to their home`, async ({ page }) => {
    await signInAs(page, account);

    await expectScreen(page, heading);
    const banner = page.getByRole('banner');
    await expect(banner).toContainText('Fixwell Home Services');
    await expect(banner).toContainText(`${name} · ${role}`);
  });
}

test('a manager has the delete controls a dispatcher does not', async ({ page }) => {
  const { inquiryId } = SEED.fixwell;
  // A seeded job that `npm run seed:files` gives no file: a job with files cannot be deleted.
  const jobId = '11111111-2222-4000-8000-000000000003';
  const pages = [
    { path: `/inquiries/${inquiryId}`, heading: 'Avery Pemberton', control: 'Delete inquiry' },
    {
      path: `/jobs/${jobId}`,
      heading: 'Replace stair light fitting',
      control: 'Delete job',
    },
  ];

  await signInAs(page, 'fixwell.manager');
  for (const { path, heading, control } of pages) {
    await page.goto(path);
    await expectScreen(page, heading);
    await expect(page.getByText(control, { exact: true })).toBeVisible();
  }

  await page.context().clearCookies();
  await signInAs(page, 'fixwell.dispatcher');
  for (const { path, heading, control } of pages) {
    await page.goto(path);
    await expectScreen(page, heading);
    await expect(page.getByText(control, { exact: true })).toHaveCount(0);
    // Also not hidden in the page.
    await expect(page.getByText('Confirm delete')).toHaveCount(0);
  }
});

for (const [technician, other] of [
  ['tech1', 'tech2'],
  ['tech2', 'tech1'],
] as const) {
  test(`${technician} sees their own jobs and nobody else's`, async ({ page }) => {
    await signInAs(page, `fixwell.${technician}`);
    await expectScreen(page, 'My jobs');

    const { jobs } = SEED.fixwell;
    for (const title of jobs[technician]) {
      await expect(records(page).filter({ hasText: title }).first()).toBeVisible();
    }
    for (const title of [...jobs[other], ...jobs.unassigned]) {
      await expect(page.getByRole('main')).not.toContainText(title);
    }
  });
}

test('a technician has no way to the inquiries', async ({ page }) => {
  await signInAs(page, 'fixwell.tech1');

  const navigation = page.getByRole('navigation', { name: 'Main', exact: true });
  await expect(navigation.getByRole('link', { name: 'My jobs' })).toBeVisible();
  await expect(navigation.getByRole('link', { name: 'Inquiries' })).toHaveCount(0);

  for (const path of ['/inquiries', '/inquiries/new', `/inquiries/${SEED.fixwell.inquiryId}`]) {
    await gotoNotFound(page, path);
    await expect(page.getByText('Fictional company, demo data')).toBeVisible();
    await expect(page.getByRole('main')).not.toContainText('Avery Pemberton');
  }
});

test("a technician cannot open another technician's job", async ({ page }) => {
  await signInAs(page, 'fixwell.tech1');

  await page.goto(`/jobs/${SEED.fixwell.jobId}`);
  await expectScreen(page, 'Diagnose washing machine stopping mid cycle');

  await gotoNotFound(page, `/jobs/${SEED.fixwell.otherJobId}`);
  await expect(page.getByRole('main')).not.toContainText('Fix shower running cold');
});
