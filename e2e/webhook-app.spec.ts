/** What the people of both companies see of an inquiry that came in by webhook. */
import { test as base, expect, gotoNotFound } from './fixtures';
import { expectScreen, records, SEED, signInAs } from './helpers';
import { expectAccepted, inquiryEvent, markerFixture, send } from './webhook-helpers';

const test = base.extend<{ marker: string }>({ marker: markerFixture });

test('the Fixwell manager sees it as a web form inquiry', async ({ page, request, marker }) => {
  const sent = [
    { name: `${marker} Appliance`, service: 'appliance-repair', label: 'Appliance repair' },
    { name: `${marker} Fence`, service: 'other', label: 'Other' },
  ];
  for (const { name, service } of sent) {
    await expectAccepted(await send(request, inquiryEvent(marker, { name, service })));
  }

  await signInAs(page, 'fixwell.manager');

  await expectScreen(page, 'Inquiries');
  for (const { name, label } of sent) {
    const record = records(page).filter({ hasText: name });
    await expect(record).toHaveCount(1);
    await expect(record.getByText(label, { exact: true })).toBeVisible();
    await expect(record.getByText('Web form', { exact: true })).toBeVisible();
  }
});

test('the Harbourline manager does not see it', async ({ page, request, marker }) => {
  const id = await expectAccepted(await send(request, inquiryEvent(marker)));

  await signInAs(page, 'harbourline.manager');

  // The list is there, with Harbourline's own customers in it.
  await expect(records(page).filter({ hasText: SEED.harbourline.customers[0] })).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText(marker);
  await gotoNotFound(page, `/inquiries/${id}`);
  await expect(page.locator('body')).not.toContainText(marker);
});
