import { expect, gotoNotFound, test, type Page } from './fixtures';
import {
  confirmDelete,
  createInquiry,
  createJob,
  expectScreen,
  headerBadge,
  SEED,
  signInAs,
  uniqueMarker,
} from './helpers';

/** How long a change may take to reach a board that is open. */
const LIVE = { timeout: 5_000 };

const liveStatus = (page: Page) => page.getByTestId('live-status');

const column = (page: Page, label: string) =>
  page.getByRole('group').filter({
    has: page.getByRole('heading', { level: 2, name: new RegExp(`^${label} \\(\\d+\\)$`) }),
  });

const cardsOf = (page: Page) => page.getByTestId('board-card');

async function openBoard(page: Page): Promise<void> {
  await page.goto('/board');
  await expectScreen(page, 'Board');
  await expect(liveStatus(page)).toHaveAttribute('data-state', 'live');
  await expect(liveStatus(page)).toHaveText('Live');
}

/**
 * The job signals that reach the page's sockets, whatever the page does with them. To be called
 * before the board is opened.
 */
function recordSignals(page: Page): string[] {
  const signals: string[] = [];
  page.on('websocket', (socket) =>
    socket.on('framereceived', ({ payload }) => {
      const frame = payload.toString();
      if (frame.includes('job_id')) signals.push(frame);
    }),
  );
  return signals;
}

const about = (signals: string[], jobId: string) =>
  signals.filter((frame) => frame.includes(jobId));

const idOf = (path: string) => path.split('/').pop()!;

test('a board follows the changes another session of its company makes, and no other board does', async ({
  page,
  openSession,
}) => {
  test.slow();
  const marker = uniqueMarker();
  const title = `${marker} Job`;
  const otherTitle = `${uniqueMarker()} Harbourline job`;

  const signals = recordSignals(page);
  await signInAs(page, 'fixwell.dispatcher');
  await page
    .getByRole('navigation', { name: 'Main', exact: true })
    .getByRole('link', { name: 'Board' })
    .click();
  await expect(page).toHaveURL('/board');
  await expectScreen(page, 'Board');
  await expect(liveStatus(page)).toHaveAttribute('data-state', 'live');

  const other = await openSession('harbourline dispatcher');
  const otherSignals = recordSignals(other);
  await signInAs(other, 'harbourline.dispatcher');
  await openBoard(other);
  const otherCountBefore = Number(await liveStatus(other).getAttribute('data-messages'));

  const manager = await openSession('fixwell manager');
  await signInAs(manager, 'fixwell.manager');
  const inquiryPath = await createInquiry(manager, `${marker} Customer`);

  // Gone if the board's document is loaded again.
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));

  const jobPath = await createJob(manager, title);
  const card = cardsOf(page).filter({ hasText: title });
  await expect(
    column(page, 'Scheduled').getByTestId('board-card').filter({ hasText: title }),
  ).toBeVisible(LIVE);
  // So that the mark seen after the next change is the mark of that change.
  await expect(card).not.toHaveAttribute('data-changed', LIVE);

  const steps = [
    { field: 'Assignee', option: 'Sam Okafor', status: 'Assigned' },
    { field: 'Status', option: 'In progress', status: 'In progress' },
    { field: 'Status', option: 'Done', status: 'Done' },
  ];
  for (const { field, option, status } of steps) {
    await manager.getByLabel(field).selectOption({ label: option });
    await manager.getByRole('button', { name: 'Save changes' }).click();

    await expect(card).toHaveAttribute('data-changed', 'true', LIVE);
    await expect(card.getByText('Just updated')).toBeVisible();
    await expect(
      column(page, status).getByTestId('board-card').filter({ hasText: title }),
    ).toBeVisible(LIVE);
    await expect(card).toHaveCount(1);
    await expect(card).not.toHaveAttribute('data-changed', LIVE);
    await expect(card.getByText('Just updated')).toHaveCount(0);
    await expect(headerBadge(manager, status)).toBeVisible();
  }

  await confirmDelete(manager, 'job');
  await expect(manager).toHaveURL('/jobs');
  await expect(card).toHaveCount(0, LIVE);

  await expect(page).toHaveURL('/board');
  expect(await page.evaluate(() => 'sameDocument' in window)).toBe(true);
  // What the other company's sockets are searched for below is what did arrive here.
  expect(about(signals, idOf(jobPath)).length).toBeGreaterThanOrEqual(5);

  // A change of Harbourline's own reaches its board, so that board was listening all along,
  // and anything of Fixwell's would have got there before it.
  const otherManager = await openSession('harbourline manager');
  await signInAs(otherManager, 'harbourline.manager');
  const otherInquiryPath = await createInquiry(otherManager, `${otherTitle} customer`);
  const otherJobPath = await createJob(otherManager, otherTitle);
  await expect(cardsOf(other).filter({ hasText: otherTitle })).toBeVisible(LIVE);
  await expect.poll(() => about(otherSignals, idOf(otherJobPath)).length).toBeGreaterThan(0);

  expect(about(otherSignals, idOf(jobPath))).toEqual([]);
  await expect(other.getByRole('main')).not.toContainText(title);
  // The counter shows what arrived, no more and no less. It is not expected to stand still:
  // another run of this test may be changing Harbourline jobs at the same time.
  await expect
    .poll(async () => {
      const count = Number(await liveStatus(other).getAttribute('data-messages'));
      return count > otherCountBefore && count === otherSignals.length;
    })
    .toBe(true);

  await otherManager.goto(otherJobPath);
  await confirmDelete(otherManager, 'job');
  await expect(otherManager).toHaveURL('/jobs');
  await otherManager.goto(otherInquiryPath);
  await confirmDelete(otherManager, 'inquiry');
  await expect(otherManager).toHaveURL('/inquiries');
  await manager.goto(inquiryPath);
  await confirmDelete(manager, 'inquiry');
  await expect(manager).toHaveURL('/inquiries');
});

test('the columns of the board can be collapsed and opened again', async ({ page }) => {
  await signInAs(page, 'fixwell.dispatcher');
  await openBoard(page);

  // A seeded job that no test changes.
  const scheduled = column(page, 'Scheduled');
  const card = scheduled
    .getByTestId('board-card')
    .filter({ hasText: SEED.fixwell.jobs.unassigned[0] });
  const heading = scheduled.getByRole('heading', { level: 2 });
  await expect(card).toBeVisible();

  await heading.click();
  await expect(card).toBeHidden();
  await expect(scheduled).not.toHaveAttribute('open');

  await heading.click();
  await expect(card).toBeVisible();
  await expectScreen(page, 'Board');
});

test('a technician has no board', async ({ page }) => {
  await signInAs(page, 'fixwell.tech1');
  const navigation = page.getByRole('navigation', { name: 'Main', exact: true });
  await expect(navigation.getByRole('link').first()).toBeVisible();
  await expect(navigation.getByRole('link', { name: 'Board' })).toHaveCount(0);

  await gotoNotFound(page, '/board');
  await expect(liveStatus(page)).toHaveCount(0);
  await expect(cardsOf(page)).toHaveCount(0);
});

test('the board sends a visitor who is not signed in to the login page', async ({ page }) => {
  await page.goto('/board');

  await expect(page).toHaveURL('/login?next=%2Fboard');
});
