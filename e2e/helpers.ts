import { randomUUID } from 'node:crypto';
import type { Locator, Request } from '@playwright/test';
import { expect, type Page } from './fixtures';

export type Account =
  `${'fixwell' | 'harbourline'}.${'manager' | 'dispatcher' | 'tech1' | 'tech2'}`;

// Copied from supabase/seed.sql. No test changes these rows.
export const SEED = {
  fixwell: {
    customers: [
      'Avery Pemberton',
      'Rowan Castell',
      'Imani Ferreira',
      'Gideon Ray',
      'Marisol Venn',
      'Otto Brandvold',
      'Nadia Quill',
      'Hollis Grant',
    ],
    jobs: {
      tech1: ['Diagnose washing machine stopping mid cycle', 'Replace stair light fitting'],
      tech2: ['Fix shower running cold', 'Repair fridge cooling', 'Install two outdoor sockets'],
      unassigned: [
        'Deep clean before new tenants',
        'Annual boiler and pipework check',
        'Carpet cleaning for a ground floor office',
      ],
    },
    technicians: ['Sam Okafor', 'Lena Varga'],
    inquiryId: '11111111-1111-4000-8000-000000000001',
    /** Assigned to tech1. */
    jobId: '11111111-2222-4000-8000-000000000001',
    /** Assigned to tech2. */
    otherJobId: '11111111-2222-4000-8000-000000000002',
  },
  harbourline: {
    customers: [
      'Beatrix Sollen',
      'Callum Reyes',
      'Saoirse Lind',
      'Emeric Vale',
      'Tamsin Okoro',
      'Lucan Meyer',
      'Verity Shaw',
      'Anselm Duarte',
    ],
    jobs: {
      tech1: [
        'Clean windows and gutters',
        'Replace leaking radiator valve',
        'Unblock shared drain',
      ],
      tech2: ['Trace fault tripping the fuse box', 'Repair noisy tumble dryer'],
      unassigned: [
        'Service communal stairwell lighting',
        'Oven door seal replacement',
        'After-builders clean',
      ],
    },
    technicians: ['Dana Kovac', 'Jules Mbeki'],
    inquiryId: '22222222-1111-4000-8000-000000000001',
    jobId: '22222222-2222-4000-8000-000000000001',
    otherJobId: '22222222-2222-4000-8000-000000000002',
  },
};

export const jobTitles = (company: keyof typeof SEED) => Object.values(SEED[company].jobs).flat();

/** Names a row so that it cannot be taken for one of another test or an earlier run. */
export const uniqueMarker = () => `E2E ${randomUUID().slice(0, 8)}`;

/**
 * What every page must have: its heading, the demo notice, nothing wider than the screen,
 * and on a phone nothing of the content left under the bottom navigation.
 */
export async function expectScreen(page: Page, heading: string): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible();
  await expect(page.getByText('Fictional company, demo data')).toBeVisible();

  const viewport = page.viewportSize()!.width;
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(scrollWidth).toBeLessThanOrEqual(Math.min(clientWidth, viewport));

  const navigation = page.getByRole('navigation', { name: 'Main', exact: true });
  if (viewport < 768 && (await navigation.count()) > 0) {
    const bar = await navigation.boundingBox();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const content = await page.getByRole('main').boundingBox();
    expect(content!.y + content!.height).toBeLessThanOrEqual(bar!.y);
    await page.evaluate(() => window.scrollTo(0, 0));
  }
}

/** Nothing lies over the control and none of it is off to a side. */
export async function expectReachable(control: Locator) {
  await control.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  const reached = await control.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return {
      onTop: element === hit || element.contains(hit),
      inside: box.left >= 0 && box.right <= document.documentElement.clientWidth,
    };
  });
  expect(reached).toEqual({ onTop: true, inside: true });
}

/** Signs in with the button of the demo panel and waits for the role's first page. */
export async function signInAs(page: Page, account: Account): Promise<void> {
  await page.goto('/login');
  await page.getByRole('button', { name: `Sign in as ${account}@example.com` }).click();
  const technician = account.includes('.tech');
  await expect(page).toHaveURL(technician ? '/jobs' : '/inquiries');
}

export async function signOut(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/login');
  await expectScreen(page, 'Sign in');
}

/** The rows of a list: cards on a phone, table rows on a desktop. */
export const records = (page: Page) => page.getByTestId('record').filter({ visible: true });

/** The status badge next to the page heading. */
export const headerBadge = (page: Page, label: string) =>
  page.getByRole('heading', { level: 1 }).locator('../..').getByText(label, { exact: true });

/** A value in the details of a record. */
export const detail = (page: Page, value: string) =>
  page.getByRole('definition').filter({ hasText: value });

/** Signed in as office staff: creates an inquiry and ends on its page. */
export async function createInquiry(page: Page, customer: string): Promise<string> {
  await page.goto('/inquiries/new');
  await expectScreen(page, 'New inquiry');
  await page.getByLabel('Customer name').fill(customer);
  await page.getByLabel('Service').selectOption({ label: 'Electrical' });
  await page.getByLabel('Message').fill(`Message from ${customer}`);
  await page.getByRole('button', { name: 'Create inquiry' }).click();
  await expect(page).toHaveURL(/\/inquiries\/[0-9a-f-]{36}$/);
  await expectScreen(page, customer);
  return new URL(page.url()).pathname;
}

/** On an inquiry's page: creates a job from it and ends on the job's page. */
export async function createJob(page: Page, title: string): Promise<string> {
  await page.getByLabel('Job title').fill(title);
  await page.getByLabel('Job address').fill('1 Test Quay, Northbay');
  await page.getByRole('button', { name: 'Create job' }).click();
  await expect(page).toHaveURL(/\/jobs\/[0-9a-f-]{36}$/);
  await expectScreen(page, title);
  return new URL(page.url()).pathname;
}

/** On a record's page: both steps of the delete control. */
export async function confirmDelete(page: Page, what: 'inquiry' | 'job'): Promise<void> {
  await page.getByText(`Delete ${what}`, { exact: true }).click();
  await page.getByRole('button', { name: 'Confirm delete' }).click();
}

/** Sends a captured action call with the cookies of another page's visitor. */
export async function replay(page: Page, request: Request) {
  const headers = Object.fromEntries(
    Object.entries(await request.allHeaders()).filter(
      ([name]) => !name.startsWith(':') && !['cookie', 'content-length', 'host'].includes(name),
    ),
  );
  expect(headers).toHaveProperty('next-action');
  return page.context().request.post(request.url(), {
    headers,
    data: request.postDataBuffer()!,
    maxRedirects: 0,
  });
}
