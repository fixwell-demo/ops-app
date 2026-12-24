import { expect, gotoNotFound, test } from './fixtures';
import {
  confirmDelete,
  createInquiry,
  createJob,
  detail,
  expectScreen,
  headerBadge,
  records,
  signInAs,
  signOut,
  uniqueMarker,
} from './helpers';

test('an inquiry becomes a job, is carried out and is removed', async ({ page }) => {
  test.slow();
  const marker = uniqueMarker();
  const customer = `${marker} Customer`;
  const title = `${marker} Job`;
  const note = `${marker} note: fitting replaced.`;
  const navigation = page.getByRole('navigation', { name: 'Main', exact: true });

  await signInAs(page, 'fixwell.manager');
  const inquiryPath = await createInquiry(page, customer);

  await navigation.getByRole('link', { name: 'Inquiries' }).click();
  await expectScreen(page, 'Inquiries');
  await records(page).filter({ hasText: customer }).getByRole('link', { name: customer }).click();
  await expectScreen(page, customer);
  await expect(headerBadge(page, 'New')).toBeVisible();

  await page.getByLabel('Status').selectOption({ label: 'In review' });
  await page.getByRole('button', { name: 'Update status' }).click();
  await expect(headerBadge(page, 'In review')).toBeVisible();

  const jobPath = await createJob(page, title);
  await expect(headerBadge(page, 'Scheduled')).toBeVisible();
  await page.getByRole('link', { name: 'View the source inquiry' }).click();
  await expect(page).toHaveURL(inquiryPath);
  await expect(headerBadge(page, 'Converted')).toBeVisible();
  await page.getByRole('link', { name: title }).click();
  await expect(page).toHaveURL(jobPath);

  await page.getByLabel('Assignee').selectOption({ label: 'Sam Okafor' });
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await expect(headerBadge(page, 'Assigned')).toBeVisible();
  await expect(detail(page, 'Sam Okafor')).toBeVisible();
  await signOut(page);

  await signInAs(page, 'fixwell.tech1');
  await expectScreen(page, 'My jobs');
  await records(page).filter({ hasText: title }).getByRole('link', { name: title }).click();
  await expectScreen(page, title);
  await page.getByRole('button', { name: 'Start job' }).click();
  await expect(headerBadge(page, 'In progress')).toBeVisible();
  await page.getByLabel('Notes').fill(note);
  await page.getByRole('button', { name: 'Mark done' }).click();
  await expect(headerBadge(page, 'Done')).toBeVisible();
  await expect(detail(page, note)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mark done' })).toHaveCount(0);
  await signOut(page);

  await signInAs(page, 'fixwell.manager');
  await page.goto(jobPath);
  await expectScreen(page, title);
  await expect(headerBadge(page, 'Done')).toBeVisible();
  await expect(detail(page, note)).toBeVisible();

  await confirmDelete(page, 'job');
  await expect(page).toHaveURL('/jobs');
  await expectScreen(page, 'Jobs');
  await expect(records(page).first()).toBeVisible();
  await expect(page.getByRole('link', { name: title })).toHaveCount(0);
  await gotoNotFound(page, jobPath);

  await page.goto(inquiryPath);
  await expectScreen(page, customer);
  await confirmDelete(page, 'inquiry');
  await expect(page).toHaveURL('/inquiries');
  await expectScreen(page, 'Inquiries');
  await expect(records(page).first()).toBeVisible();
  await expect(page.getByRole('link', { name: customer })).toHaveCount(0);
  await gotoNotFound(page, inquiryPath);
});

test('an incomplete inquiry shows field errors and is not created', async ({ page }) => {
  const customer = `${uniqueMarker()} Incomplete`;
  await signInAs(page, 'fixwell.manager');
  await page.goto('/inquiries/new');
  await expectScreen(page, 'New inquiry');
  const name = page.getByLabel('Customer name');
  const message = page.getByLabel('Message');
  const create = page.getByRole('button', { name: 'Create inquiry' });

  await create.click();
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await expect(name).toHaveAccessibleDescription('Enter the customer’s name.');
  await expect(message).toHaveAccessibleDescription('Enter the message.');
  await expect(page).toHaveURL('/inquiries/new');

  // With a name that can be looked for afterwards, and only the message missing.
  await name.fill(customer);
  await create.click();
  await expect(name).not.toHaveAttribute('aria-invalid');
  await expect(message).toHaveAccessibleDescription('Enter the message.');
  await expect(name).toHaveValue(customer);
  await expect(page).toHaveURL('/inquiries/new');

  await page.goto('/inquiries');
  await expect(records(page).first()).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText(customer);
});
