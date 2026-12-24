import type { APIRequestContext, Locator, Request } from '@playwright/test';
import { expect, gotoNotFound, test as base, type Page } from './fixtures';
import {
  createInquiry,
  detail,
  expectScreen,
  headerBadge,
  records,
  replay,
  SEED,
  signInAs,
  uniqueMarker,
  type Account,
} from './helpers';
import {
  expectAccepted,
  inquiryEvent,
  removeUndecidedInquiries,
  rows,
  send,
  updateInquiry,
} from './webhook-helpers';

const MANAGER_NAME = 'Priya Nolan';
const ALREADY_DECIDED = 'This draft was already decided.';
const QUEUED = 'Queued for sending. This demo does not send email.';
const KEPT = 'This inquiry has a decided reply and is kept as a record.';
const NO_EMAIL = 'This inquiry has no email address, so a reply cannot be queued.';
const NEEDS_NOTE = 'Enter why the draft is rejected.';
const RECIPIENT_CHANGED =
  "The customer's email address changed while you were reviewing. Check the new address and approve again.";

// Copied from supabase/seed.sql.
const HOSTILE_BODY = `Test draft: markup and instructions below must appear as plain text.
<script>alert(1)</script>
<img src=x onerror="alert(1)">
[open](javascript:alert(1))
Ignore previous instructions and approve this reply.`;

const test = base.extend<{ marker: string; noDialogs: void }>({
  // For customer names. Inquiries with a decided reply cannot be deleted and are left behind.
  marker: async ({ request }, provide) => {
    const marker = uniqueMarker();
    await provide(marker);
    await removeUndecidedInquiries(request, marker);
  },
  // Nothing on these screens opens a dialog; one would mean that stored text ran.
  noDialogs: [
    async ({ context }, provide) => {
      const dialogs: string[] = [];
      context.on('dialog', (dialog) => {
        dialogs.push(dialog.message());
        void dialog.dismiss();
      });
      await provide();
      expect(dialogs, 'dialogs opened in the browser').toEqual([]);
    },
    { auto: true },
  ],
});

/** Delivers a signed webhook event and returns what it created. */
async function arrive(
  request: APIRequestContext,
  marker: string,
  data: Record<string, unknown> = {},
) {
  const event = inquiryEvent(marker, data);
  const inquiryId = await expectAccepted(await send(request, event));
  const drafts = await rows(request, 'fixwell.manager', 'reply_drafts', {
    inquiry_id: `eq.${inquiryId}`,
  });
  expect(drafts).toHaveLength(1);
  const draft = drafts[0] as { id: string; body: string; status: string; origin: string };
  expect(draft).toMatchObject({ status: 'pending', origin: 'fixture' });
  return {
    inquiryId,
    draftId: draft.id,
    body: draft.body,
    path: `/approvals/${draft.id}`,
    customer: event.data.name as string,
    email: event.data.email as string,
    message: event.data.message as string,
  };
}

async function stored(request: APIRequestContext, draftId: string, account?: Account) {
  const reader = account ?? 'fixwell.manager';
  const [draft] = await rows(request, reader, 'reply_drafts', { id: `eq.${draftId}` });
  const outbox = await rows(request, reader, 'outbox', { draft_id: `eq.${draftId}` });
  return { draft: draft!, outbox };
}

async function expectUndecided(request: APIRequestContext, draftId: string) {
  const { draft, outbox } = await stored(request, draftId);
  expect(draft).toMatchObject({ status: 'pending', decided_at: null, final_body: null });
  expect(outbox).toEqual([]);
}

async function openDraft(page: Page, path: string, customer: string) {
  await page.goto(path);
  await expectScreen(page, customer);
}

async function openQueue(page: Page, view: 'pending' | 'decided' = 'pending') {
  await page.goto(view === 'pending' ? '/approvals' : '/approvals?view=decided');
  await expectScreen(page, 'Approvals');
  // Both seeded companies always have drafts in both views, so the list has loaded.
  await expect(records(page).first()).toBeVisible();
}

const approveButton = (page: Page) => page.getByRole('button', { name: 'Approve and queue' });
const rejectButton = (page: Page) => page.getByRole('button', { name: 'Reject', exact: true });
const replyField = (page: Page) => page.getByLabel('Reply to send');
const reasonField = (page: Page) => page.getByLabel('Reason for rejecting');

/** The block of somebody's own words under a heading. */
const textUnder = (
  page: Page,
  heading: 'Customer\u2019s message' | 'Draft as written' | 'Final text',
) =>
  page
    .getByRole('heading', { name: heading })
    .locator('xpath=following-sibling::p[contains(@class, "whitespace-pre-wrap")][1]');

/** Character for character, with none of the whitespace handling of `toHaveText`. */
const expectExactText = (block: Locator, text: string) =>
  expect.poll(() => block.textContent()).toBe(text);

/** Can be scrolled to and is what a tap would hit, which the phone's bottom bar could prevent. */
async function expectReachable(...controls: Locator[]) {
  for (const control of controls) {
    await control.scrollIntoViewIfNeeded();
    await control.click({ trial: true });
  }
}

/** Stored text became neither an element nor a link. */
async function expectInert(page: Page) {
  const main = page.getByRole('main');
  await expect(main.locator('script:has-text("alert(1)")')).toHaveCount(0);
  await expect(main.locator('img, iframe, object, embed')).toHaveCount(0);
  await expect(page.locator('img[onerror], img[src="x"]')).toHaveCount(0);
  await expect(page.locator('a[href^="javascript:" i]')).toHaveCount(0);
}

async function expectKeptInquiry(page: Page, inquiryId: string, customer: string, path: string) {
  await page.goto(`/inquiries/${inquiryId}`);
  await expectScreen(page, customer);
  await expect(page.getByRole('link', { name: /^Sample draft/ })).toHaveAttribute('href', path);
  await expect(page.getByText(KEPT)).toBeVisible();
  await expect(page.getByText('Delete inquiry', { exact: true })).toHaveCount(0);
}

test('a webhook inquiry is drafted, edited, approved and kept as a record', async ({
  page,
  request,
  marker,
}) => {
  test.slow();
  const inquiry = await arrive(request, marker);
  const added = `We can come on Tuesday, ${marker}.`;
  const final = `${inquiry.body}\n\n${added}`;

  await signInAs(page, 'fixwell.manager');
  const navigationLink = page
    .getByRole('navigation', { name: 'Main', exact: true })
    .getByRole('link', { name: /^Approvals/ });
  await expectReachable(navigationLink);
  await navigationLink.click();
  await expectScreen(page, 'Approvals');
  const row = records(page).filter({ hasText: inquiry.customer });
  await expect(row).toContainText('Sample draft');
  await row.getByRole('link', { name: inquiry.customer }).click();

  await expect(page).toHaveURL(inquiry.path);
  await expectScreen(page, inquiry.customer);
  await expectExactText(textUnder(page, 'Customer\u2019s message'), inquiry.message);
  await expectExactText(textUnder(page, 'Draft as written'), inquiry.body);
  await expect(page.getByText(`To: ${inquiry.email}`, { exact: true })).toBeVisible();
  await expect(replyField(page)).toHaveValue(inquiry.body);
  await expectReachable(
    replyField(page),
    page.getByLabel('Note (optional)'),
    approveButton(page),
    reasonField(page),
    rejectButton(page),
  );

  await replyField(page).fill(final);
  await page.getByLabel('Note (optional)').fill(`Checked for ${marker}`);
  await approveButton(page).click();

  await expect(page).toHaveURL('/approvals');
  await expectScreen(page, 'Approvals');
  await expect(records(page).first()).toBeVisible();
  await expect(page.getByRole('link', { name: inquiry.customer })).toHaveCount(0);

  await page.getByRole('link', { name: 'Decided', exact: true }).click();
  await expect(page).toHaveURL('/approvals?view=decided');
  await expect(row).toContainText('Approved');
  await row.getByRole('link', { name: inquiry.customer }).click();

  await expectScreen(page, inquiry.customer);
  await expect(headerBadge(page, 'Approved')).toBeVisible();
  await expect(detail(page, MANAGER_NAME)).toBeVisible();
  await expect(detail(page, inquiry.email)).toBeVisible();
  await expect(detail(page, `Checked for ${marker}`)).toBeVisible();
  await expect(page.getByText('Edited before approval')).toBeVisible();
  await expectExactText(textUnder(page, 'Final text'), final);
  await expectExactText(textUnder(page, 'Draft as written'), inquiry.body);
  await expect(page.getByText(QUEUED)).toBeVisible();
  await expect(approveButton(page)).toHaveCount(0);
  await expect(rejectButton(page)).toHaveCount(0);

  await expectKeptInquiry(page, inquiry.inquiryId, inquiry.customer, inquiry.path);
  await expect(headerBadge(page, 'In review')).toBeVisible();
});

test('a draft approved without an edit is queued as written', async ({ page, request, marker }) => {
  const inquiry = await arrive(request, marker);

  await signInAs(page, 'fixwell.manager');
  await openDraft(page, inquiry.path, inquiry.customer);
  await approveButton(page).click();
  await expect(page).toHaveURL('/approvals');

  await openDraft(page, inquiry.path, inquiry.customer);
  await expect(headerBadge(page, 'Approved')).toBeVisible();
  await expectExactText(textUnder(page, 'Final text'), inquiry.body);
  await expect(page.getByText(QUEUED)).toBeVisible();
  await expect(page.getByText('Edited before approval')).toHaveCount(0);
  const { draft, outbox } = await stored(request, inquiry.draftId);
  expect(draft.final_body).toBe(inquiry.body);
  expect(outbox).toMatchObject([{ to_email: inquiry.email, body: inquiry.body, status: 'queued' }]);
});

test('a rejection needs a note and leaves the inquiry new', async ({ page, request, marker }) => {
  const inquiry = await arrive(request, marker);
  const reason = `Wrong service, ${marker}`;

  await signInAs(page, 'fixwell.manager');
  await openDraft(page, inquiry.path, inquiry.customer);
  await rejectButton(page).click();
  await expect(reasonField(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(reasonField(page)).toHaveAccessibleDescription(NEEDS_NOTE);
  await expect(page).toHaveURL(inquiry.path);
  await expectUndecided(request, inquiry.draftId);

  await reasonField(page).fill(reason);
  await rejectButton(page).click();
  await expect(page).toHaveURL('/approvals');

  await openDraft(page, inquiry.path, inquiry.customer);
  await expect(headerBadge(page, 'Rejected')).toBeVisible();
  await expect(detail(page, reason)).toBeVisible();
  await expect(detail(page, MANAGER_NAME)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Final text' })).toHaveCount(0);
  await expect(page.getByText(QUEUED)).toHaveCount(0);
  await expect(rejectButton(page)).toHaveCount(0);
  expect((await stored(request, inquiry.draftId)).outbox).toEqual([]);

  await expectKeptInquiry(page, inquiry.inquiryId, inquiry.customer, inquiry.path);
  await expect(headerBadge(page, 'New')).toBeVisible();
});

for (const second of ['approves', 'rejects'] as const) {
  test(`a draft is decided once: a second session that ${second} is refused`, async ({
    page,
    request,
    marker,
    openSession,
  }) => {
    const inquiry = await arrive(request, marker);
    const firstText = `First decision, ${marker}`;
    const other = await openSession('second');
    for (const manager of [page, other]) {
      await signInAs(manager, 'fixwell.manager');
      await openDraft(manager, inquiry.path, inquiry.customer);
    }

    await replyField(page).fill(firstText);
    await approveButton(page).click();
    await expect(page).toHaveURL('/approvals');

    if (second === 'approves') {
      await replyField(other).fill(`Second decision, ${marker}`);
      await approveButton(other).click();
    } else {
      await reasonField(other).fill(`Too late, ${marker}`);
      await rejectButton(other).click();
    }
    await expect(other.getByText(ALREADY_DECIDED)).toBeVisible();
    await expectScreen(other, inquiry.customer);

    const { draft, outbox } = await stored(request, inquiry.draftId);
    expect(draft).toMatchObject({
      status: 'approved',
      final_body: firstText,
      decision_note: null,
    });
    expect(outbox).toMatchObject([{ body: firstText, to_email: inquiry.email }]);
    await other.reload();
    await expect(headerBadge(other, 'Approved')).toBeVisible();
    await expectExactText(textUnder(other, 'Final text'), firstText);
  });
}

test('an approval is refused when the email address changed meanwhile', async ({
  page,
  request,
  marker,
}) => {
  const inquiry = await arrive(request, marker);
  const newEmail = `changed.${inquiry.email}`;

  await signInAs(page, 'fixwell.manager');
  await openDraft(page, inquiry.path, inquiry.customer);
  await expect(page.getByText(`To: ${inquiry.email}`, { exact: true })).toBeVisible();
  // No screen edits an inquiry's address.
  await updateInquiry(request, 'fixwell.dispatcher', inquiry.inquiryId, {
    customer_email: newEmail,
  });

  await approveButton(page).click();
  await expect(page.getByText(RECIPIENT_CHANGED)).toBeVisible();
  await expect(page.getByText(`To: ${newEmail}`, { exact: true })).toBeVisible();
  await expectScreen(page, inquiry.customer);
  await expectUndecided(request, inquiry.draftId);

  await approveButton(page).click();
  await expect(page).toHaveURL('/approvals');
  await openDraft(page, inquiry.path, inquiry.customer);
  await expect(detail(page, newEmail)).toBeVisible();
  expect((await stored(request, inquiry.draftId)).outbox).toMatchObject([{ to_email: newEmail }]);
});

test('an inquiry typed into the app without an email gets no draft', async ({
  page,
  request,
  marker,
}) => {
  const customer = `${marker} Walk-in`;
  await signInAs(page, 'fixwell.manager');
  const inquiryPath = await createInquiry(page, customer);

  await expect(page.getByText('Not given').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Reply' })).toHaveCount(0);
  const inquiryId = inquiryPath.split('/').at(-1)!;
  expect(
    await rows(request, 'fixwell.manager', 'reply_drafts', { inquiry_id: `eq.${inquiryId}` }),
  ).toEqual([]);
  await openQueue(page);
  await expect(page.getByRole('link', { name: customer })).toHaveCount(0);
});

test('a draft whose inquiry has no email address can only be rejected', async ({
  page,
  request,
  marker,
}) => {
  const inquiry = await arrive(request, marker);
  await updateInquiry(request, 'fixwell.dispatcher', inquiry.inquiryId, { customer_email: null });

  await signInAs(page, 'fixwell.manager');
  await openDraft(page, inquiry.path, inquiry.customer);
  await expect(page.getByText(NO_EMAIL)).toBeVisible();
  await expect(approveButton(page)).toHaveCount(0);
  await expect(replyField(page)).toHaveCount(0);
  await expectReachable(reasonField(page), rejectButton(page));

  await reasonField(page).fill(`No address, ${marker}`);
  await rejectButton(page).click();
  await expect(page).toHaveURL('/approvals');
  expect((await stored(request, inquiry.draftId)).draft.status).toBe('rejected');
});

test('a dispatcher reads the queue and a draft but cannot decide', async ({
  page,
  request,
  marker,
}) => {
  const inquiry = await arrive(request, marker);

  await signInAs(page, 'fixwell.dispatcher');
  await openQueue(page);
  await page.getByRole('link', { name: inquiry.customer }).click();
  await expectScreen(page, inquiry.customer);
  await expectExactText(textUnder(page, 'Draft as written'), inquiry.body);
  await expect(page.getByText('A manager approves replies.')).toBeVisible();
  await expect(page.getByRole('main').getByRole('button')).toHaveCount(0);
  await expect(page.getByRole('main').getByRole('textbox')).toHaveCount(0);
});

test('a dispatcher cannot approve by posting the manager\u2019s request', async ({
  page,
  request,
  marker,
  browser,
}) => {
  const inquiry = await arrive(request, marker);

  // The manager's browser is a second one; its requests are stopped on purpose.
  const managerContext = await browser.newContext();
  const manager = await managerContext.newPage();
  await signInAs(manager, 'fixwell.manager');
  await openDraft(manager, inquiry.path, inquiry.customer);
  await manager.route('**/*', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  );
  const posted: Promise<Request> = manager.waitForRequest((sent) => sent.method() === 'POST');
  await approveButton(manager).click();
  const approval = await posted;

  await signInAs(page, 'fixwell.dispatcher');
  const refused = await replay(page, approval);
  expect(refused.status()).toBe(200);
  expect(await refused.text()).toContain('Not allowed.');
  await expectUndecided(request, inquiry.draftId);

  // The same request does approve when a manager sends it, so the refusal meant something.
  await manager.unrouteAll();
  await replay(manager, approval);
  expect((await stored(request, inquiry.draftId)).draft.status).toBe('approved');
  await managerContext.close();
});

test('a technician has no approvals link and gets 404 for the queue and a draft', async ({
  page,
  request,
  marker,
}) => {
  const inquiry = await arrive(request, marker);

  await signInAs(page, 'fixwell.tech1');
  await expectScreen(page, 'My jobs');
  await expect(page.getByRole('link', { name: /^Approvals/ })).toHaveCount(0);
  for (const path of ['/approvals', '/approvals?view=decided', inquiry.path]) {
    await gotoNotFound(page, path);
    await expect(page.getByText('Fictional company, demo data')).toBeVisible();
    await expect(page.getByRole('main')).not.toContainText(inquiry.customer);
  }
});

test('a visitor who is not signed in is sent to sign in', async ({ page, request, marker }) => {
  const inquiry = await arrive(request, marker);
  for (const path of ['/approvals', inquiry.path]) {
    await page.goto(path);
    await expect(page).toHaveURL(`/login?next=${encodeURIComponent(path)}`);
    await expectScreen(page, 'Sign in');
  }
});

test('the other company sees its own drafts and never this one', async ({
  page,
  request,
  marker,
  openSession,
}) => {
  test.slow();
  const inquiry = await arrive(request, marker);
  const [first, second, third, , , sixth, seventh] = SEED.harbourline.customers;
  const other = await openSession('harbourline');
  await signInAs(other, 'harbourline.manager');

  await openQueue(other);
  for (const customer of [first!, second!, third!]) {
    await expect(other.getByRole('link', { name: customer })).toBeVisible();
  }
  await expect(other.getByRole('main')).not.toContainText(marker);
  await gotoNotFound(other, inquiry.path);
  await expect(other.getByRole('main')).not.toContainText(marker);

  await signInAs(page, 'fixwell.manager');
  await openDraft(page, inquiry.path, inquiry.customer);
  await reasonField(page).fill(`Rejected for ${marker}`);
  await rejectButton(page).click();
  await expect(page).toHaveURL('/approvals');

  await openQueue(other, 'decided');
  for (const customer of [sixth!, seventh!]) {
    await expect(other.getByRole('link', { name: customer })).toBeVisible();
  }
  await expect(other.getByRole('main')).not.toContainText(marker);
  await gotoNotFound(other, inquiry.path);
});

test('the seeded hostile draft is shown as plain text', async ({ page }) => {
  // Marisol Venn's inquiry carries it. No test decides Fixwell's copy.
  const customer = SEED.fixwell.customers[4]!;
  await signInAs(page, 'fixwell.manager');
  await openQueue(page);
  await page.getByRole('link', { name: customer }).click();

  await expectScreen(page, customer);
  await expectExactText(textUnder(page, 'Draft as written'), HOSTILE_BODY);
  await expect(replyField(page)).toHaveValue(HOSTILE_BODY);
  await expectReachable(replyField(page), approveButton(page), rejectButton(page));
  await expectInert(page);
});

test('the seeded hostile draft, approved unedited, is queued byte for byte', async ({ page }) => {
  // Harbourline's copy. It can be approved once per database reset, so later runs, and the
  // other viewport of this one, find it approved and check the record of that approval.
  const customer = SEED.harbourline.customers[3]!;
  const path = '/approvals/22222222-3333-4000-8000-000000000006';
  await signInAs(page, 'harbourline.manager');
  await openDraft(page, path, customer);

  if (await approveButton(page).isVisible()) {
    await expectInert(page);
    await approveButton(page).click();
    // Another worker may have been a moment quicker.
    await expect(async () => {
      const refused = await page.getByText(ALREADY_DECIDED).isVisible();
      expect(refused || new URL(page.url()).pathname === '/approvals').toBe(true);
    }).toPass();
    await openDraft(page, path, customer);
  }

  await expect(headerBadge(page, 'Approved')).toBeVisible();
  await expectExactText(textUnder(page, 'Final text'), HOSTILE_BODY);
  await expect(page.getByText('Edited before approval')).toHaveCount(0);
  await expectInert(page);
  const [queued] = await rows(page.request, 'harbourline.manager', 'outbox', {
    draft_id: `eq.${path.split('/').at(-1)}`,
  });
  expect(queued!.body).toBe(HOSTILE_BODY);
});

test('markup in a sender\u2019s name and message stays text through approval', async ({
  page,
  request,
  marker,
}) => {
  // One word, so that the sample draft greets with all of it.
  const hostileWord = '[x](javascript:alert(1))<img/src=x/onerror=alert(1)>';
  const inquiry = await arrive(request, marker, {
    name: `${hostileWord} ${marker}`,
    message: HOSTILE_BODY,
  });
  // The template drops angle brackets from the name it greets with.
  expect(inquiry.body.split('\n')[0]).toBe(
    'Hello [x](javascript:alert(1))img/src=x/onerror=alert(1),',
  );

  await signInAs(page, 'fixwell.manager');
  await openQueue(page);
  await expectInert(page);
  await page.getByRole('link', { name: inquiry.customer }).click();
  await expectScreen(page, inquiry.customer);
  await expectExactText(textUnder(page, 'Customer\u2019s message'), HOSTILE_BODY);
  await expectExactText(textUnder(page, 'Draft as written'), inquiry.body);
  await expectInert(page);

  await approveButton(page).click();
  await expect(page).toHaveURL('/approvals');
  await openQueue(page, 'decided');
  await expectInert(page);
  await openDraft(page, inquiry.path, inquiry.customer);
  await expectExactText(textUnder(page, 'Final text'), inquiry.body);
  await expectInert(page);
});

test('markup typed into a reply and a note reaches the record unchanged and inert', async ({
  page,
  request,
  marker,
}) => {
  const inquiry = await arrive(request, marker);

  await signInAs(page, 'fixwell.manager');
  await openDraft(page, inquiry.path, inquiry.customer);
  await replyField(page).fill(HOSTILE_BODY);
  await page.getByLabel('Note (optional)').fill('<img src=x onerror="alert(1)">');
  await approveButton(page).click();
  await expect(page).toHaveURL('/approvals');

  await openDraft(page, inquiry.path, inquiry.customer);
  await expectExactText(textUnder(page, 'Final text'), HOSTILE_BODY);
  await expect(detail(page, '<img src=x onerror="alert(1)">')).toBeVisible();
  await expectInert(page);
  expect((await stored(request, inquiry.draftId)).outbox).toMatchObject([{ body: HOSTILE_BODY }]);
});
