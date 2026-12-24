/**
 * A name or title of one long word, which the webhook and the forms accept, stays inside the
 * screen on every page that shows it, on a desktop and a phone.
 */
import { randomUUID } from 'node:crypto';
import { api } from './deposit-helpers';
import { expect, test } from './fixtures';
import { expectScreen, records, signInAs, uniqueMarker } from './helpers';
import { companyId } from './job-files-helpers';
import {
  expectAccepted,
  inquiryEvent,
  removeUndecidedInquiries,
  rows,
  send,
} from './webhook-helpers';

test('a name of 120 characters in one word does not widen any page', async ({ page, request }) => {
  const marker = uniqueMarker();
  const tag = marker.split(' ')[1]!;
  const name = tag.padEnd(120, 'a');
  const title = tag.padEnd(120, 'b');
  const jobId = randomUUID();

  try {
    // Through the webhook, so that there is a draft to approve as well.
    const inquiryId = await expectAccepted(await send(request, inquiryEvent(marker, { name })));
    const [draft] = await rows(request, 'fixwell.manager', 'reply_drafts', {
      inquiry_id: `eq.${inquiryId}`,
    });
    const made = await api(request, 'fixwell.manager', 'POST', 'jobs', {
      data: {
        id: jobId,
        company_id: companyId('fixwell'),
        title,
        service_type: 'plumbing',
        address: '1 Test Quay, Northbay',
      },
    });
    expect(made.status(), 'creating a job').toBe(201);

    await signInAs(page, 'fixwell.manager');
    for (const [path, heading, shown] of [
      ['/inquiries', 'Inquiries', name],
      ['/approvals', 'Approvals', name],
      ['/jobs', 'Jobs', title],
    ] as const) {
      await page.goto(path);
      await expect(records(page).filter({ hasText: shown })).toBeVisible();
      await expectScreen(page, heading);
    }

    await page.goto('/board');
    await expect(page.getByRole('link', { name: title })).toBeVisible();
    await expectScreen(page, 'Board');

    for (const [path, heading] of [
      [`/inquiries/${inquiryId}`, name],
      [`/approvals/${draft!.id as string}`, name],
      [`/jobs/${jobId}`, title],
    ] as const) {
      await page.goto(path);
      await expect(page.getByRole('main')).toContainText(heading);
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(width, path).toBeLessThanOrEqual(page.viewportSize()!.width);
    }
  } finally {
    await api(request, 'fixwell.manager', 'DELETE', 'jobs', { params: { id: `eq.${jobId}` } });
    await removeUndecidedInquiries(request, tag);
  }
});
