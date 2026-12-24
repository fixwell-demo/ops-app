// The two public demo pages: the isolation check anyone can run, and the run log the hub reads.
import type { APIRequestContext } from '@playwright/test';
import { expect, type Page } from './fixtures';
import { createInquiry, createJob, expectScreen, signInAs, uniqueMarker } from './helpers';
import { addFile, rest, test as base } from './job-files-helpers';
import {
  expectAccepted,
  inquiryEvent,
  removeInquiry,
  removeUndecidedInquiries,
  rows,
  send,
  sessionOf,
  localEnv,
} from './webhook-helpers';

const test = base.extend<{ marker: string }>({
  marker: async ({ request }, provide) => {
    const marker = uniqueMarker();
    await provide(marker);
    await removeUndecidedInquiries(request, marker);
  },
});

const HUB = 'https://fixwelldemo.com';
const HEADING = 'Tenant isolation, checked live';
const COMPANIES = ['Fixwell Home Services', 'Harbourline Property Care'];

type Run = { at: string; input: string; output: string; duration_ms: number; result: string };

async function runsOf(request: APIRequestContext, skill: string): Promise<Run[]> {
  const response = await request.get('/demo/runs', { params: { skill } });
  expect(response.status(), `the runs of ${skill}`).toBe(200);
  const body = (await response.json()) as { skill: string; runs: Run[] };
  expect(body.skill).toBe(skill);
  expect(body.runs.length).toBeLessThanOrEqual(50);
  return body.runs;
}

/** Presses the button until numbers show: an address may press it 5 times a minute. */
async function runCheck(page: Page): Promise<void> {
  await expect(async () => {
    await page.goto('/demo/rls');
    await page.getByRole('button', { name: 'Run the isolation check' }).click();
    await expect(page.getByRole('table')).toHaveCount(2, { timeout: 10_000 });
  }).toPass({ timeout: 90_000, intervals: [15_000] });
}

/**
 * The runs of a skill, once there is one that passes. An answer is kept for 30 seconds, and
 * only 20 runs of a skill are logged a minute, so this asks for any such run, not for one of
 * this test's own.
 */
async function loggedRuns(
  request: APIRequestContext,
  skill: string,
  passes: (run: Run) => boolean = () => true,
): Promise<Run[]> {
  let runs: Run[] = [];
  await expect(async () => {
    runs = await runsOf(request, skill);
    expect(runs.some(passes), `a run of ${skill}`).toBe(true);
  }).toPass({ timeout: 45_000, intervals: [5_000] });
  return runs;
}

async function expectIsolated(page: Page): Promise<void> {
  for (const company of COMPANIES) {
    const table = page.getByRole('table', { name: new RegExp(`^${company} manager`) });
    for (const records of ['Inquiries', 'Jobs', 'Reply drafts']) {
      const cells = table.getByRole('row', { name: new RegExp(`^${records}`) }).getByRole('cell');
      await expect(cells.nth(0)).toHaveText('0');
      await expect(cells.nth(1)).toHaveText(/^[1-9]\d*$/);
    }
  }
  await expect(page.getByText("✓ 0 of the other company's rows")).toHaveCount(2);
}

test('the landing page leads to the isolation check', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'See tenant isolation checked live' }).click();

  await expect(page).toHaveURL('/demo/rls');
  await expectScreen(page, HEADING);
});

test('a visitor runs the check without signing in, and stays signed out', async ({
  page,
  request,
}) => {
  test.setTimeout(150_000);
  await page.goto('/demo/rls');
  await expectScreen(page, HEADING);
  await expect(page.getByText(/row-level security\s+decides/)).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);

  await runCheck(page);
  await expectIsolated(page);
  await expectScreen(page, HEADING);

  expect(await page.context().cookies()).toEqual([]);
  await page.goto('/inquiries');
  await expect(page).toHaveURL(/\/login/);

  const runs = await loggedRuns(request, 'supabase-rls', (run) => run.result === 'ok');
  for (const run of runs) {
    for (const company of COMPANIES) {
      expect(`${run.input} ${run.output}`).not.toContain(company);
    }
  }
});

test('a signed-in visitor stays signed in as themselves', async ({ page }) => {
  test.setTimeout(150_000);
  await signInAs(page, 'fixwell.dispatcher');

  await runCheck(page);
  await expectIsolated(page);

  await page.goto('/inquiries');
  await expect(page).toHaveURL('/inquiries');
  await expect(page.getByText('· Dispatcher')).toBeVisible();
  await expect(page.getByText('Fixwell Home Services', { exact: true })).toBeVisible();
});

test('each feature logs its runs, with nothing a person typed in them', async ({
  page,
  request,
  jobs,
  marker,
}) => {
  // Each skill may be waited for while a kept answer runs out.
  test.setTimeout(400_000);
  await runCheck(page);

  const event = inquiryEvent(marker);
  const inquiryId = await expectAccepted(await send(request, event));

  const [draft] = await rows(request, 'fixwell.manager', 'reply_drafts', {
    inquiry_id: `eq.${inquiryId}`,
  });
  const decided = await request.post(`${localEnv('SUPABASE_URL')}/rest/v1/rpc/decide_reply_draft`, {
    headers: await sessionOf(request, 'fixwell.manager'),
    data: { p_draft_id: draft!.id, p_decision: 'rejected', p_decision_note: `Note ${marker}` },
  });
  expect(decided.status(), 'deciding the draft').toBe(200);

  const job = await jobs();
  await addFile(request, 'fixwell.dispatcher', job.id, { name: `${marker}.png` });

  await signInAs(page, 'fixwell.manager');
  const inquiryPath = await createInquiry(page, `${marker} Form`);
  const jobPath = await createJob(page, `${marker} Logged job`);

  const typed = [marker, event.data.email as string, event.data.message as string];
  for (const skill of [
    'supabase-rls',
    'supabase-edge-functions',
    'supabase-realtime',
    'supabase-auth-storage',
    'nextjs-supabase-app',
    'human-approval-queue',
  ]) {
    const runs = await loggedRuns(request, skill);
    const text = JSON.stringify(runs);
    for (const value of typed) expect(text, skill).not.toContain(value);
  }

  const removed = await rest(request, 'fixwell.manager', 'DELETE', 'jobs', {
    params: { id: `eq.${jobPath.split('/').at(-1)}` },
  });
  expect(removed.ok(), 'deleting the job of the test').toBe(true);
  await removeInquiry(request, inquiryPath.split('/').at(-1)!);
});

test('the run log can be read by the hub and by no other origin', async ({ request }) => {
  const read = (origin: string) =>
    request.get('/demo/runs?skill=supabase-rls', { headers: { origin } });

  const hub = await read(HUB);
  expect(hub.status()).toBe(200);
  expect(hub.headers()['access-control-allow-origin']).toBe(HUB);
  expect(hub.headers()['access-control-allow-credentials']).toBeUndefined();
  expect(hub.headers()['cache-control']).toBe('public, max-age=30');
  expect(hub.headers()['content-type']).toBe('application/json');
  expect(hub.headers()['vary']).toContain('Origin');
  expect(hub.headers()['set-cookie']).toBeUndefined();

  const other = await read('https://evil.example');
  expect(other.status()).toBe(200);
  expect(other.headers()['access-control-allow-origin']).toBeUndefined();

  const preflight = await request.fetch('/demo/runs', {
    method: 'OPTIONS',
    headers: { origin: HUB, 'access-control-request-method': 'GET' },
  });
  expect(preflight.status()).toBe(204);
  expect(preflight.headers()['access-control-allow-origin']).toBe(HUB);
  expect(preflight.headers()['access-control-allow-methods']).toBe('GET, OPTIONS');

  expect((await request.post('/demo/runs?skill=supabase-rls')).status()).toBe(405);
});

test('a malformed skill is refused', async ({ request }) => {
  const response = await request.get('/demo/runs?skill=Not%20a%20skill');

  expect(response.status()).toBe(400);
  expect(await response.json()).toEqual({ error: 'invalid_skill' });
});
