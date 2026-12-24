/** The Deposit panel of a job and the public pages a payer returns to, on a desktop and a phone. */
import type { APIRequestContext } from '@playwright/test';
import {
  deliver,
  depositsOfJob,
  newJob,
  stripeEvent,
  SUBCONTRACTOR,
  type Deposit,
} from './deposit-helpers';
import { expect, gotoNotFound, test, type Page } from './fixtures';
import { expectReachable, expectScreen, signInAs, type Account } from './helpers';
import { UUID } from './webhook-helpers';

const SKILL = 'stripe-connect-payouts';
const AMOUNT_ERROR = /Enter an amount from 5\.00 to 500\.00/;
const KEPT = 'This job has a deposit and is kept as a record.';
const RETURN_PAGES = [
  ['/pay/thanks', 'Thank you.', 'Your payment is being confirmed.'],
  ['/pay/cancelled', 'The payment was not completed.', 'You can close this page.'],
] as const;

const panel = (page: Page) =>
  page.getByRole('heading', { level: 2, name: 'Deposit', exact: true }).locator('..');
/** The value next to a label of the panel. */
const term = (page: Page, label: string) =>
  panel(page)
    .locator('dt')
    .filter({ hasText: new RegExp(`^${label}$`) })
    .locator('xpath=following-sibling::dd[1]');

const subcontractor = (page: Page) => page.getByLabel('Subcontractor');
const amount = (page: Page) => page.getByLabel('Amount (EUR)');
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const requestButton = (page: Page) => button(page, 'Request deposit');
const releaseButton = (page: Page) => button(page, 'Release payout');
const paymentLink = (page: Page) => page.getByRole('link', { name: 'Open the payment page' });

async function openJob(page: Page, account: Account, job: { path: string; title: string }) {
  await signInAs(page, account);
  await page.goto(job.path);
  await expectScreen(page, job.title);
}

async function reload(page: Page, title: string) {
  await page.reload();
  await expectScreen(page, title);
}

/** Fills the form, sends it and waits for the server's answer. */
async function ask(page: Page, value: string) {
  await subcontractor(page).selectOption({ label: SUBCONTRACTOR.fixwell.name });
  await amount(page).fill(value);
  const answered = page.waitForResponse((response) => response.request().method() === 'POST');
  await requestButton(page).click();
  await answered;
}

/** What a dispatcher is shown: the deposit, and nothing to do with it. */
async function expectReadOnly(page: Page, status: string) {
  await expect(term(page, 'Status')).toHaveText(status);
  for (const name of ['Request deposit', 'Cancel request', 'Release payout']) {
    await expect(button(page, name)).toHaveCount(0);
  }
  await expect(amount(page)).toHaveCount(0);
}

async function sendEvent(request: APIRequestContext, type: string, deposit: Deposit) {
  const response = await deliver(request, stripeEvent(type, deposit));
  expect(response.status()).toBe(200);
  return (await response.json()) as { outcome: string };
}

type Run = { input: string; output: string };

/**
 * The run log takes 20 runs of a skill a minute and drops the rest, and the other deposit tests
 * run at the same time. So while the payout of 135.00 is missing from it, the event is sent again
 * under a new id: it changes nothing, and is logged once there is room.
 */
async function loggedRuns(request: APIRequestContext, deposit: Deposit): Promise<Run[]> {
  let runs: Run[] = [];
  await expect(async () => {
    const response = await request.get('/demo/runs', { params: { skill: SKILL } });
    expect(response.status()).toBe(200);
    runs = ((await response.json()) as { runs: Run[] }).runs;
    const found = runs.some(({ input }) => input === 'payout.paid, 135.00 EUR');
    if (!found) await sendEvent(request, 'payout.paid', deposit);
    expect(found, 'a run of the payout').toBe(true);
  }).toPass({ timeout: 150_000, intervals: [10_000] });
  return runs;
}

test('a deposit is requested, paid, held until the job is done and paid out', async ({
  page,
  context,
  request,
  openSession,
}) => {
  test.setTimeout(300_000);
  const job = await newJob(request, 'fixwell');
  const deposits = () => depositsOfJob(request, 'fixwell', job.id);

  await openJob(page, 'fixwell.manager', job);
  await expect(panel(page).getByText('No deposit yet.')).toBeVisible();
  await expect(page.getByText('Delete job', { exact: true })).toBeVisible();
  const dispatcher = await openSession('dispatcher');
  await openJob(dispatcher, 'fixwell.dispatcher', job);
  await expect(panel(dispatcher).getByText('No deposit yet.')).toBeVisible();
  await expect(requestButton(dispatcher)).toHaveCount(0);
  await expect(amount(dispatcher)).toHaveCount(0);
  // A second tab, left as the page was before there was any deposit.
  const stale = await context.newPage();
  await stale.goto(job.path);
  await expectScreen(stale, job.title);

  for (const control of [subcontractor(page), amount(page), requestButton(page)]) {
    await expectReachable(control);
  }
  for (const value of ['4.99', '500.01']) {
    // A page of its own each time, so that the error seen is the one of this value.
    await reload(page, job.title);
    await ask(page, value);
    await expect(amount(page)).toHaveAttribute('aria-invalid', 'true');
    await expect(amount(page)).toHaveAccessibleDescription(AMOUNT_ERROR);
    await expect(amount(page)).toHaveValue(value);
  }
  expect(await deposits()).toEqual([]);

  await ask(page, '150.00');
  await expect(term(page, 'Status')).toHaveText('Waiting for payment');
  await expect(term(page, 'Amount')).toHaveText('€150.00');
  await expect(term(page, 'Platform fee')).toHaveText('€15.00');
  await expect(term(page, 'Subcontractor receives')).toHaveText('€135.00');
  await expect(term(page, 'Subcontractor')).toHaveText(SUBCONTRACTOR.fixwell.name);
  const address = new URL((await paymentLink(page).getAttribute('href'))!);
  expect(['checkout.stripe.com', '127.0.0.1:12111']).toContain(address.host);
  await expectReachable(paymentLink(page));
  await expectReachable(button(page, 'Cancel request'));
  await expect(releaseButton(page)).toHaveCount(0);
  await expect(page.getByText(KEPT)).toBeVisible();
  await expect(page.getByText('Delete job', { exact: true })).toHaveCount(0);
  await expectScreen(page, job.title);

  await ask(stale, '20.00');
  await expect(
    stale.getByRole('alert').filter({ hasText: 'This job already has a deposit in progress.' }),
  ).toBeVisible();
  const made = await deposits();
  expect(made).toHaveLength(1);
  const deposit = made[0]!;

  await reload(dispatcher, job.title);
  await expectReadOnly(dispatcher, 'Waiting for payment');

  const technician = await openSession('technician');
  await openJob(technician, 'fixwell.tech1', job);
  await expect(panel(technician)).toHaveCount(0);
  await expect(technician.getByText('€150.00')).toHaveCount(0);

  const neighbour = await openSession('neighbour');
  await signInAs(neighbour, 'harbourline.manager');
  await gotoNotFound(neighbour, job.path);

  // Where the payer is sent back to: anyone may open these, and they decide nothing.
  const payer = await openSession('payer');
  for (const [path, heading] of RETURN_PAGES) {
    await payer.goto(path);
    await expectScreen(payer, heading);
  }
  await reload(page, job.title);
  await expect(term(page, 'Status')).toHaveText('Waiting for payment');
  expect((await deposits())[0]!.status).toBe('pending');

  expect(await sendEvent(request, 'checkout.session.completed', deposit)).toMatchObject({
    outcome: 'applied',
  });
  await reload(page, job.title);
  await expect(term(page, 'Status')).toHaveText('Paid, held for the subcontractor');
  await expect(
    panel(page).getByText('The payout can be released when the job is done.'),
  ).toBeVisible();
  await expect(releaseButton(page)).toHaveCount(0);

  await reload(technician, job.title);
  await expectReachable(button(technician, 'Start job'));
  await button(technician, 'Start job').click();
  await button(technician, 'Mark done').click();
  await expect(button(technician, 'Mark done')).toHaveCount(0);
  await expect(panel(technician)).toHaveCount(0);

  await reload(dispatcher, job.title);
  await expectReadOnly(dispatcher, 'Paid, held for the subcontractor');

  await reload(page, job.title);
  await expectReachable(releaseButton(page));
  await releaseButton(page).click();
  await expect(term(page, 'Status')).toHaveText('Payout released');
  await expect(page.getByText('The payout is on its way to the bank.')).toBeVisible();
  await expectScreen(page, job.title);

  // With the account and the epoch the deposit carries.
  const released = (await deposits())[0]!;
  expect(await sendEvent(request, 'payout.paid', released)).toMatchObject({ outcome: 'applied' });
  await reload(page, job.title);
  await expect(term(page, 'Status')).toHaveText('Paid out');
  await expect(releaseButton(page)).toHaveCount(0);
  // The record stays, and so does its job.
  await expect(page.getByText(KEPT)).toBeVisible();

  const runs = await loggedRuns(request, released);
  for (const run of runs) {
    expect(run.input).toMatch(/^(checkout\.session|payout|charge)\.[a-z_.]+, \d+\.\d{2} EUR$/);
  }
  const text = JSON.stringify(runs);
  expect(text).not.toMatch(new RegExp(UUID.source.slice(1, -1)));
  expect(text).not.toMatch(/\b(acct|cs|pi|po|ch|evt)_/);
  for (const named of ['@', job.title, SUBCONTRACTOR.fixwell.name, 'Sam Okafor']) {
    expect(text).not.toContain(named);
  }
});

test('the pages a payer returns to are public and kept out of search engines', async ({ page }) => {
  for (const [path, heading, sentence] of RETURN_PAGES) {
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    await expect(page).toHaveURL(path);
    await expectScreen(page, heading);
    await expect(page.getByText(sentence, { exact: true })).toBeVisible();
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  }
  expect(await page.context().cookies()).toEqual([]);
});
