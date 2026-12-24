/** The Attachments panel of a job, on a desktop and on a phone. */
import type { APIRequestContext, Locator } from '@playwright/test';
import { expect, gotoNotFound, type Page } from './fixtures';
import { confirmDelete, expectScreen, replay, signInAs, type Account } from './helpers';
import {
  addFile,
  fileRows,
  HTML,
  JPEG,
  newFileRow,
  PDF,
  PNG,
  POLYGLOT,
  rest,
  storage,
  supabaseUrl,
  SVG,
  test,
  tooLarge,
  WEBP,
  type Job,
} from './job-files-helpers';

/** Starts as a PDF and goes on as HTML. */
const PDF_WITH_HTML = Buffer.concat([Buffer.from('%PDF-'), HTML]);
const WRONG_TYPE = 'Only JPEG, PNG, WebP and PDF files can be attached.';

const items = (page: Page) => page.getByRole('main').getByRole('listitem');
const item = (page: Page, name: string) => items(page).filter({ hasText: name });
const input = (page: Page) => page.getByLabel('Add a file');
const upload = (page: Page) => page.getByRole('button', { name: 'Upload' });
const alert = (page: Page, text: string) => page.getByRole('alert').filter({ hasText: text });
const deleteControl = (row: Locator) => row.getByText('Delete file', { exact: true });

async function openJob(page: Page, account: Account, job: Job) {
  await signInAs(page, account);
  await page.goto(job.path);
  await expectScreen(page, job.title);
}

async function choose(page: Page, name: string, mimeType: string, buffer: Buffer) {
  await input(page).setInputFiles({ name, mimeType, buffer });
}

/** Sends the chosen file and waits for the server's answer. */
async function send(page: Page) {
  const answered = page.waitForResponse((response) => response.request().method() === 'POST');
  await upload(page).click();
  await answered;
}

/** Nothing lies over the control and none of it is off to a side. */
async function expectReachable(control: Locator) {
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

/** Presses "Open" and returns the address the new tab asked for. */
async function open(page: Page, name: string): Promise<string> {
  const requested = page
    .context()
    .waitForEvent('request', (request) => request.url().includes('/storage/v1/object/sign/'));
  await page.getByRole('button', { name: `Open ${name}`, exact: true }).click();
  const url = (await requested).url();
  await expect(item(page, name).getByRole('link', { name: 'Open the file' })).toHaveAttribute(
    'href',
    url,
  );
  return url;
}

/** `request` holds none of the app's cookies: the link alone has to be enough. */
async function expectFile(
  request: APIRequestContext,
  url: string,
  bytes: Buffer,
  contentType: string,
) {
  const response = await request.get(url);
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toBe(contentType);
  expect(response.headers()['content-disposition']).toMatch(/^attachment/);
  const body = await response.body();
  expect(body.length).toBe(bytes.length);
  expect(body).toEqual(bytes);
}

async function expectSavedAs(request: APIRequestContext, url: string, name: string) {
  const response = await request.get(url);
  // Storage quotes the plain `filename` only when it has to; `filename*` always ends the header.
  expect(response.headers()['content-disposition']).toMatch(/^attachment;/);
  expect(response.headers()['content-disposition']).toContain(
    `filename*=UTF-8''${encodeURIComponent(name)}`,
  );
  expect(response.headers()['content-disposition']).not.toMatch(/\.(exe|html)\b/);
}

test('files are attached, opened and deleted by those who may', async ({
  page,
  request,
  openSession,
  baseURL,
  jobs,
}) => {
  test.slow();
  const job = await jobs();

  await openJob(page, 'fixwell.dispatcher', job);
  await expect(page.getByText('No files yet.')).toBeVisible();
  await expectReachable(input(page));
  await expectReachable(upload(page));
  await choose(page, 'before.png', 'image/png', PNG);
  await upload(page).click();
  await expect(item(page, 'before.png')).toContainText(`PNG image · 1 kB · Theo Marsh`);
  await choose(page, 'checklist.pdf', 'application/pdf', PDF);
  await upload(page).click();
  await expect(item(page, 'checklist.pdf')).toContainText(`PDF document · 1 kB · Theo Marsh`);
  await expect(items(page)).toHaveCount(2);
  await expectScreen(page, job.title);

  const url = await open(page, 'checklist.pdf');
  const link = new URL(url);
  expect(link.origin).toBe(new URL(supabaseUrl('/')).origin);
  expect(link.origin).not.toBe(new URL(baseURL!).origin);
  const token = link.searchParams.get('token')!;
  const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
  expect(claims.exp - claims.iat, 'lifetime of the link in seconds').toBe(60);
  await expectFile(request, url, PDF, 'application/pdf');

  const technician = await openSession('technician');
  await openJob(technician, 'fixwell.tech1', job);
  await expect(items(technician)).toHaveCount(2);
  await expectFile(request, await open(technician, 'before.png'), PNG, 'image/png');
  await expect(deleteControl(items(technician))).toHaveCount(0);
  await choose(technician, 'after.webp', 'image/webp', WEBP);
  await upload(technician).click();
  const own = item(technician, 'after.webp');
  await expect(own).toContainText(`WebP image · 1 kB · Sam Okafor`);
  await expect(deleteControl(items(technician))).toHaveCount(1);
  await expectReachable(own.getByRole('button', { name: 'Open after.webp' }));
  await expectReachable(deleteControl(own));
  await deleteControl(own).click();
  await expectReachable(own.getByRole('button', { name: 'Confirm delete' }));
  await own.getByRole('button', { name: 'Confirm delete' }).click();
  await expect(items(technician)).toHaveCount(2);
  await expectScreen(technician, job.title);

  const manager = await openSession('manager');
  await openJob(manager, 'fixwell.manager', job);
  await expect(deleteControl(items(manager))).toHaveCount(2);
  const picture = item(manager, 'before.png');
  await deleteControl(picture).click();
  // The first step only asks.
  await expect(picture.getByText('The file is removed for good.')).toBeVisible();
  expect(await fileRows(request, 'fixwell.manager', job.id)).toHaveLength(2);
  await picture.getByRole('button', { name: 'Confirm delete' }).click();
  await expect(items(manager)).toHaveCount(1);
  await expect(item(manager, 'before.png')).toHaveCount(0);
  const [left] = await fileRows(request, 'fixwell.manager', job.id);
  expect(left.original_name).toBe('checklist.pdf');
  expect(await storage.list(request, 'fixwell.manager', 'fixwell', job.id)).toEqual([
    left.object_path.split('/').at(-1),
  ]);
});

test('what is not an allowed file is refused, by its bytes and its size', async ({
  page,
  request,
  jobs,
}) => {
  const job = await jobs();
  await openJob(page, 'fixwell.dispatcher', job);

  const refused: [string, string, Buffer, string][] = [
    ['photo.png', 'image/png', HTML, WRONG_TYPE],
    ['drawing.svg', 'image/svg+xml', SVG, WRONG_TYPE],
    ['drawing.png', 'image/png', SVG, WRONG_TYPE],
    ['nothing.png', 'image/png', Buffer.alloc(0), 'This file is empty.'],
  ];
  for (const [name, type, bytes, message] of refused) {
    await choose(page, name, type, bytes);
    await send(page);
    await expect(alert(page, message), name).toBeVisible();
  }
  await expect(page.getByText('No files yet.')).toBeVisible();
  expect(await fileRows(request, 'fixwell.dispatcher', job.id)).toEqual([]);

  // Over 5 MB is stopped in the page: pressing Upload sends nothing at all.
  const sent: string[] = [];
  page.on('request', (outgoing) => {
    if (outgoing.method() === 'POST') sent.push(outgoing.url());
  });
  await choose(page, 'huge.png', 'image/png', tooLarge());
  await expect(alert(page, 'Files can be up to 5 MB.')).toBeVisible();
  await upload(page).click();
  await expect(alert(page, 'Files can be up to 5 MB.')).toBeVisible();
  // The next file is sent, and is the first and only request since the large one was chosen.
  await choose(page, 'small.jpg', 'image/jpeg', JPEG);
  await upload(page).click();
  await expect(item(page, 'small.jpg')).toContainText('JPEG image');
  expect(sent).toHaveLength(1);
  await expect(items(page)).toHaveCount(1);
});

test('the type is that of the bytes, and a name is only ever text', async ({
  page,
  request,
  jobs,
}) => {
  test.slow();
  const job = await jobs();
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  await openJob(page, 'fixwell.dispatcher', job);
  const long = `${'a'.repeat(150)}.png`;

  const files: [chosen: string, shown: string, type: string, bytes: Buffer][] = [
    ['../../etc/passwd.png', 'passwd.png', 'PNG image', PNG],
    ['<img src=x onerror=alert(1)>.png', '<img src=x onerror=alert(1)>.png', 'PNG image', PNG],
    // Only what follows the last slash is kept, the one of a closing tag too.
    ['<b>x</b>.pdf', 'b>.pdf', 'PDF document', PDF],
    // The ending is that of the type, whatever the file was called.
    ['scan.jpg', 'scan.pdf', 'PDF document', PDF],
    ['invoice.html', 'invoice.pdf', 'PDF document', PDF_WITH_HTML],
    [long, long, 'PNG image', PNG],
    // A PNG signature with HTML after it passes as a PNG. It is only ever a download from the
    // storage host, typed image/png.
    ['polyglot.png', 'polyglot.png', 'PNG image', POLYGLOT],
  ];
  for (const [chosen, shown, type, bytes] of files) {
    await choose(page, chosen, 'application/octet-stream', bytes);
    // The browser hands the name on as given, so that the server is what cleans it.
    expect(await input(page).evaluate((el: HTMLInputElement) => el.files![0].name)).toBe(chosen);
    await upload(page).click();
    await expect(item(page, shown).getByText(shown, { exact: true })).toBeVisible();
    await expect(item(page, shown)).toContainText(type);
  }
  await expect(page.getByRole('main').locator('img, b')).toHaveCount(0);
  await expectScreen(page, job.title);

  const rows = await fileRows(request, 'fixwell.dispatcher', job.id);
  expect(rows.map((row) => row.original_name)).toEqual(files.map(([, shown]) => shown));
  for (const row of rows) {
    expect(row.object_path).toBe(
      `${row.company_id}/${job.id}/${row.id}.${row.content_type === 'application/pdf' ? 'pdf' : 'png'}`,
    );
  }
  await expectFile(request, await open(page, 'polyglot.png'), POLYGLOT, 'image/png');
  const invoice = await open(page, 'invoice.pdf');
  await expectFile(request, invoice, PDF_WITH_HTML, 'application/pdf');
  await expectSavedAs(request, invoice, 'invoice.pdf');
  expect(dialogs, 'dialogs opened by a file name').toEqual([]);
});

test('a row written through the API is listed and saved under the ending of its type', async ({
  page,
  request,
  jobs,
}) => {
  const job = await jobs();
  await addFile(request, 'fixwell.dispatcher', job.id, { name: 'x.exe' });

  await openJob(page, 'fixwell.dispatcher', job);
  await expect(item(page, 'x.png').getByText('x.png', { exact: true })).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText('x.exe');
  await expectSavedAs(request, await open(page, 'x.png'), 'x.png');
});

test('an upload that did not finish can be removed by its uploader, on a done job too', async ({
  page,
  request,
  jobs,
}, testInfo) => {
  // A user may hold only three unfinished uploads: each project has an uploader of its own.
  const uploader = testInfo.project.name === 'phone' ? 'harbourline.tech2' : 'harbourline.tech1';
  const job = await jobs({ company: 'harbourline', assignee: uploader });
  const row = newFileRow(uploader, job.id);
  const added = await rest(request, uploader, 'POST', 'job_files', { data: row });
  expect(added.status()).toBe(201);
  const done = await rest(request, 'harbourline.dispatcher', 'PATCH', 'jobs', {
    params: { id: `eq.${job.id}` },
    data: { status: 'done' },
  });
  expect(await done.json()).toHaveLength(1);

  await openJob(page, uploader, job);
  const unfinished = item(page, row.original_name);
  await expect(unfinished).toContainText('Upload did not finish');
  await expect(unfinished.getByRole('button', { name: /^Open/ })).toHaveCount(0);
  await deleteControl(unfinished).click();
  await unfinished.getByRole('button', { name: 'Confirm delete' }).click();
  await expect(page.getByText('No files yet.')).toBeVisible();
  expect(await fileRows(request, uploader, job.id)).toEqual([]);
});

test('a job with files is deleted only after they are removed', async ({ page, request, jobs }) => {
  const job = await jobs();
  const blocked = page.getByText("Remove this job's files before deleting it.");
  await openJob(page, 'fixwell.manager', job);
  // Added after the page was shown: the delete control is still there, and is refused.
  await addFile(request, 'fixwell.dispatcher', job.id, { name: 'held.png' });
  await confirmDelete(page, 'job');
  await expect(alert(page, "Remove this job's files first.")).toBeVisible();

  await page.reload();
  await expectScreen(page, job.title);
  await expect(blocked).toBeVisible();
  await expect(page.getByText('Delete job', { exact: true })).toHaveCount(0);

  const held = item(page, 'held.png');
  await deleteControl(held).click();
  await held.getByRole('button', { name: 'Confirm delete' }).click();
  await expect(page.getByText('No files yet.')).toBeVisible();
  await expect(blocked).toHaveCount(0);
  await confirmDelete(page, 'job');
  await expect(page).toHaveURL('/jobs');
});

test('a cancelled job shows its files and takes no more', async ({ page, request, jobs }) => {
  const job = await jobs();
  const file = await addFile(request, 'fixwell.dispatcher', job.id);
  const cancelled = await rest(request, 'fixwell.dispatcher', 'PATCH', 'jobs', {
    params: { id: `eq.${job.id}` },
    data: { status: 'cancelled' },
  });
  expect(await cancelled.json()).toHaveLength(1);

  await openJob(page, 'fixwell.dispatcher', job);
  await expect(items(page)).toHaveCount(1);
  await expectFile(request, await open(page, file.original_name), PNG, 'image/png');
  await expect(input(page)).toHaveCount(0);
  await expect(upload(page)).toHaveCount(0);
});

test('a technician who is not assigned and the other company get neither the page nor a link', async ({
  page,
  request,
  openSession,
  jobs,
}) => {
  const job = await jobs();
  const file = await addFile(request, 'fixwell.dispatcher', job.id);
  await openJob(page, 'fixwell.dispatcher', job);
  const pressed = page.waitForRequest((outgoing) => outgoing.method() === 'POST');
  await open(page, file.original_name);
  const action = await pressed;
  // For its own sender the same call does give a link, so a refusal below is about the visitor.
  expect(await (await replay(page, action)).text()).toContain('token=');

  for (const account of ['fixwell.tech2', 'harbourline.manager'] as const) {
    const other = await openSession(account);
    await signInAs(other, account);
    await gotoNotFound(other, job.path);
    await expect(other.getByText(file.original_name)).toHaveCount(0);
    await expect(input(other)).toHaveCount(0);

    // The call behind "Open", sent with this visitor's cookies and the id of the file.
    const replayed = await (await replay(other, action)).text();
    expect(replayed, account).toContain('Not found.');
    expect(replayed, account).not.toContain('token=');
  }
});
