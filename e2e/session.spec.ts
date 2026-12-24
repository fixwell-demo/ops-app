import type { BrowserContext } from '@playwright/test';
import { expect, test, type Page } from './fixtures';
import { expectScreen, records, SEED, signInAs, signOut } from './helpers';
import { SENTINEL_ENV } from './sentinels';

const PROTECTED = ['/inquiries', '/jobs', `/jobs/${SEED.fixwell.jobId}`];

const loginFor = (path: string) => `/login?next=${encodeURIComponent(path)}`;

async function expectSignInRequired(page: Page) {
  for (const path of PROTECTED) {
    await page.goto(path);
    await expect(page).toHaveURL(loginFor(path));
    await expectScreen(page, 'Sign in');
  }
}

test('without a session the app pages lead to the sign-in page', async ({ page }) => {
  await expectSignInRequired(page);
});

// The session cookie, split into numbered parts when it is long.
const SESSION_COOKIE = /^sb-.+-auth-token(\.\d+)?$/;
const CHUNK = 3180;

async function sessionCookie(context: BrowserContext) {
  const parts = (await context.cookies())
    .filter(({ name }) => SESSION_COOKIE.test(name))
    .sort((a, b) => a.name.localeCompare(b.name));
  expect(parts.length).toBeGreaterThan(0);
  return {
    name: parts[0].name.replace(/\.\d+$/, ''),
    value: parts.map(({ value }) => value).join(''),
    template: parts[0],
  };
}

async function replaceSession(context: BrowserContext, value: string) {
  const { name, template } = await sessionCookie(context);
  const chunks = value.match(new RegExp(`.{1,${CHUNK}}`, 'g'))!;
  await context.clearCookies();
  await context.addCookies(
    chunks.map((chunk, index) => ({
      ...template,
      name: chunks.length === 1 ? name : `${name}.${index}`,
      value: chunk,
    })),
  );
}

type Session = { access_token: string };

const decode = (value: string) =>
  JSON.parse(Buffer.from(value.replace(/^base64-/, ''), 'base64url').toString()) as Session;
const encode = (session: Session) =>
  `base64-${Buffer.from(JSON.stringify(session)).toString('base64url')}`;

/** The same claims under a signature that is not the auth service's. */
function forge(value: string): string {
  const session = decode(value);
  const [header, payload, signature] = session.access_token.split('.');
  const middle = Math.floor(signature.length / 2);
  const changed = signature[middle] === 'A' ? 'B' : 'A';
  const forged = signature.slice(0, middle) + changed + signature.slice(middle + 1);
  return encode({ ...session, access_token: `${header}.${payload}.${forged}` });
}

const BAD_COOKIES: { kind: string; value: (real: string) => string }[] = [
  { kind: 'a garbage', value: () => 'garbage' },
  { kind: 'a forged', value: forge },
];

for (const { kind, value } of BAD_COOKIES) {
  test(`${kind} session cookie is no session`, async ({ page }) => {
    await signInAs(page, 'fixwell.manager');
    const context = page.context();
    const real = (await sessionCookie(context)).value;

    // Rewriting the real cookie keeps the session, so a refusal below is due to its value.
    await replaceSession(context, encode(decode(real)));
    await page.goto('/jobs');
    await expectScreen(page, 'Jobs');

    await replaceSession(context, value(real));
    await expectSignInRequired(page);
  });
}

test('signing in returns to the page that asked for it', async ({ page }) => {
  await page.goto('/jobs');
  await expect(page).toHaveURL('/login?next=%2Fjobs');

  // A manager's own home is /inquiries, so /jobs can only come from `next`.
  await page.getByRole('button', { name: 'Sign in as fixwell.manager@example.com' }).click();

  await expect(page).toHaveURL('/jobs');
  await expectScreen(page, 'Jobs');
});

for (const next of ['https://evil.example', '//evil.example']) {
  test(`next=${next} is ignored`, async ({ page }) => {
    await page.goto(`/login?next=${next}`);
    await expectScreen(page, 'Sign in');

    await page.getByRole('button', { name: 'Sign in as fixwell.manager@example.com' }).click();

    await expect(page).toHaveURL('/inquiries');
    await expectScreen(page, 'Inquiries');
  });
}

test('after signing out, going back does not show app data', async ({ page }) => {
  await signInAs(page, 'fixwell.manager');
  await page
    .getByRole('navigation', { name: 'Main', exact: true })
    .getByRole('link', { name: 'Jobs' })
    .click();
  await expectScreen(page, 'Jobs');
  const job = SEED.fixwell.jobs.tech1[0];
  await expect(records(page).filter({ hasText: job }).first()).toBeVisible();

  await signOut(page);
  await page.goBack();

  await expect(page).toHaveURL(/\/login/);
  await expectScreen(page, 'Sign in');
  await expect(page.locator('body')).not.toContainText(job);
});

test('server-only values are in none of the served pages', async ({ page }) => {
  const sentinels = Object.values(SENTINEL_ENV);
  async function expectClean(path: string, heading?: string) {
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    if (heading) await expectScreen(page, heading);
    else await expect(page.getByText('Fictional company, demo data')).toBeVisible();
    const served = await response!.text();
    const rendered = await page.content();
    for (const sentinel of sentinels) {
      expect(served).not.toContain(sentinel);
      expect(rendered).not.toContain(sentinel);
    }
  }

  await expectClean('/');
  await expectClean('/login', 'Sign in');

  await signInAs(page, 'fixwell.manager');
  await expectClean('/inquiries', 'Inquiries');
  await expectClean(`/jobs/${SEED.fixwell.jobId}`, SEED.fixwell.jobs.tech1[0]);
});
