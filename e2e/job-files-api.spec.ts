/** The bucket and the table behind the job files, called directly with each user's own token. */
import { expect } from './fixtures';
import { expectScreen, signInAs, type Account } from './helpers';
import {
  addFile,
  companyId,
  expectStorageRefusal,
  fileRows,
  newFileRow,
  PDF,
  PNG,
  rest,
  signedUrl,
  storage,
  SVG,
  test,
  userId,
  type Caller,
} from './job-files-helpers';

const OUTSIDERS: Caller[] = ['fixwell.tech2', 'harbourline.manager', 'harbourline.tech1', 'anon'];
const OTHER = Buffer.concat([PNG, Buffer.from('changed')]);
const name = (path: string) => path.split('/').at(-1)!;

test('the assigned technician can list, read, sign and add, and change nothing that is there', async ({
  request,
  jobs,
}) => {
  const job = await jobs();
  const file = await addFile(request, 'fixwell.dispatcher', job.id);
  const path = file.object_path;
  const caller = 'fixwell.tech1';

  expect(await storage.list(request, caller, 'fixwell', job.id)).toEqual([name(path)]);
  const downloaded = await storage.download(request, caller, path);
  expect(downloaded.status()).toBe(200);
  expect(await downloaded.body()).toEqual(PNG);
  const linked = await request.get(await signedUrl(await storage.sign(request, caller, path)));
  expect(linked.status()).toBe(200);
  expect(await linked.body()).toEqual(PNG);
  const own = await addFile(request, caller, job.id, { type: 'application/pdf', bytes: PDF });

  for (const options of [{ method: 'PUT' as const }, { upsert: true }]) {
    const overwrite = await storage.upload(request, caller, path, OTHER, 'image/png', options);
    await expectStorageRefusal(overwrite, '403', `overwrite ${JSON.stringify(options)}`);
  }
  const removed = await storage.remove(request, caller, [path]);
  expect(removed.status()).toBe(200);
  expect(await removed.json()).toEqual([]);

  const after = await storage.download(request, 'fixwell.dispatcher', path);
  expect(await after.body()).toEqual(PNG);
  expect(await storage.list(request, 'fixwell.dispatcher', 'fixwell', job.id)).toEqual(
    [name(path), name(own.object_path)].sort(),
  );
});

test('nobody else can reach the files of a job: not tech2, not the other company, not anon', async ({
  request,
  jobs,
}) => {
  const job = await jobs();
  const file = await addFile(request, 'fixwell.dispatcher', job.id);
  const path = file.object_path;
  // A row whose object is not stored yet: the one path the bucket would take an upload at. A
  // user may hold only a few of these, so those kept by the tests here are the manager's, not
  // the dispatcher's who uploads through the app in other tests.
  const pending = newFileRow('fixwell.manager', job.id);
  const added = await rest(request, 'fixwell.manager', 'POST', 'job_files', { data: pending });
  expect(added.status()).toBe(201);

  for (const caller of OUTSIDERS) {
    expect(await storage.list(request, caller, 'fixwell', job.id), `list, ${caller}`).toEqual([]);
    await expectStorageRefusal(
      await storage.download(request, caller, path),
      '404',
      `download, ${caller}`,
    );
    await expectStorageRefusal(await storage.sign(request, caller, path), '404', `sign, ${caller}`);
    await expectStorageRefusal(
      await storage.signUpload(request, caller, pending.object_path),
      '403',
      `signed upload link, ${caller}`,
    );
    for (const [target, options] of [
      [pending.object_path, {}],
      [newFileRow('fixwell.dispatcher', job.id).object_path, {}],
      [path, { method: 'PUT' as const }],
      [path, { upsert: true }],
    ] as const) {
      const upload = await storage.upload(request, caller, target, OTHER, 'image/png', options);
      await expectStorageRefusal(upload, '403', `upload, ${caller}`);
    }
    const removed = await storage.remove(request, caller, [path]);
    expect(removed.status(), `delete, ${caller}`).toBe(200);
    expect(await removed.json(), `delete, ${caller}`).toEqual([]);
  }

  // The technician of the job cannot upload at the path of somebody else's row either.
  const borrowed = await storage.upload(
    request,
    'fixwell.tech1',
    pending.object_path,
    OTHER,
    'image/png',
  );
  await expectStorageRefusal(borrowed, '403', "upload at another uploader's row");

  const published = await request.get(
    (await signedUrl(await storage.sign(request, 'fixwell.dispatcher', path))).replace(
      /\/object\/sign\/(.*)\?.*$/,
      '/object/public/$1',
    ),
  );
  expect(published.ok(), 'the bucket has no public address').toBe(false);
  const after = await storage.download(request, 'fixwell.dispatcher', path);
  expect(await after.body()).toEqual(PNG);
  expect(await storage.list(request, 'fixwell.dispatcher', 'fixwell', job.id)).toEqual([
    name(path),
  ]);
});

test('a path that is not exactly that of the own row is refused', async ({ request, jobs }) => {
  const job = await jobs();
  const theirs = await jobs({ company: 'harbourline' });
  const caller = 'fixwell.manager';
  const row = newFileRow(caller, job.id);
  const added = await rest(request, caller, 'POST', 'job_files', { data: row });
  expect(added.status()).toBe(201);
  const company = companyId('fixwell');
  const other = companyId('harbourline');
  const file = `${row.id}.png`;

  const paths = {
    'a ../ segment': `${company}/${job.id}/../${job.id}/${file}`,
    'a leading ../': `../${row.object_path}`,
    'a fourth segment': `${company}/${job.id}/more/${file}`,
    'a segment after the file': `${row.object_path}/${file}`,
    "the other company's id before an own job": `${other}/${job.id}/${file}`,
    "the other company's job": `${company}/${theirs.id}/${file}`,
    'upper-case ids': `${company}/${job.id}/${row.id}`.toUpperCase() + '.png',
    'another extension': `${company}/${job.id}/${row.id}.svg`,
    'no row': newFileRow(caller, job.id).object_path,
  };
  for (const [what, path] of Object.entries(paths)) {
    const upload = await storage.upload(request, caller, path, PNG, 'image/png');
    await expectStorageRefusal(upload, '403', what);
  }
  // Nothing was stored under the name the dotted paths would have been tidied into.
  await expectStorageRefusal(
    await storage.download(request, caller, row.object_path),
    '404',
    'the canonical path',
  );

  // Nor can a row be made for such a path, to open the way for it.
  for (const [what, path] of Object.entries(paths)) {
    if (what === 'no row') continue;
    const next = newFileRow(caller, job.id);
    const response = await rest(request, caller, 'POST', 'job_files', {
      data: { ...next, object_path: path.replaceAll(row.id, next.id) },
    });
    expect((await response.json()).code, what).toBe('23514');
  }

  // The same kind of request with the path of the row goes through.
  const upload = await storage.upload(request, caller, row.object_path, PNG, 'image/png');
  expect(upload.status()).toBe(200);
});

test('the bucket refuses a type that is declared and not allowed', async ({ request, jobs }) => {
  const job = await jobs();
  const caller = 'fixwell.manager';
  const row = newFileRow(caller, job.id, { bytes: SVG });
  const added = await rest(request, caller, 'POST', 'job_files', { data: row });
  expect(added.status()).toBe(201);

  for (const path of [row.object_path, row.object_path.replace(/png$/, 'svg')]) {
    const upload = await storage.upload(request, caller, path, SVG, 'image/svg+xml');
    await expectStorageRefusal(upload, '415', path);
  }
  expect(await storage.list(request, caller, 'fixwell', job.id)).toEqual([]);
  // The bucket looks at the declared type only: a permitted user calling the API directly could
  // still store these bytes by declaring them image/png. That is why the app, which does read the
  // bytes of what goes through it, only ever links to files on the storage host and never embeds
  // or serves them itself.
});

test('a signed link works until it expires and for its own file only', async ({
  request,
  jobs,
}) => {
  const job = await jobs();
  const caller = 'fixwell.dispatcher';
  const first = await addFile(request, caller, job.id);
  const second = await addFile(request, caller, job.id, { type: 'application/pdf', bytes: PDF });
  const url = await signedUrl(await storage.sign(request, caller, first.object_path, 5));

  const fresh = await request.get(url);
  expect(fresh.status()).toBe(200);
  expect(await fresh.body()).toEqual(PNG);

  const moved = url.replace(first.object_path, second.object_path);
  expect(moved).not.toBe(url);
  const borrowed = await request.get(moved);
  expect(borrowed.status()).toBe(400);

  await expect
    .poll(async () => (await request.get(url)).status(), {
      message: 'the link after its lifetime',
      timeout: 20_000,
      intervals: [1_000],
    })
    .toBe(400);
});

test('the rows of the files are closed to others and cannot be changed', async ({
  request,
  jobs,
}) => {
  const job = await jobs();
  const theirs = await jobs({ company: 'harbourline' });
  const file = await addFile(request, 'fixwell.dispatcher', job.id);
  const byId = { params: { id: `eq.${file.id}` } };

  expect(await fileRows(request, 'fixwell.tech1', job.id)).toHaveLength(1);
  for (const caller of ['harbourline.manager', 'fixwell.tech2'] as const) {
    expect(await fileRows(request, caller, job.id), caller).toEqual([]);
  }
  const anonymous = await rest(request, 'anon', 'GET', 'job_files', byId);
  expect(anonymous.status()).toBe(401);

  // No role has the right to update. The admins' password is not published.
  const everyone: Caller[] = [
    'fixwell.manager',
    'fixwell.dispatcher',
    'fixwell.tech1',
    'fixwell.tech2',
    'harbourline.manager',
    'anon',
  ];
  for (const caller of everyone) {
    const response = await rest(request, caller, 'PATCH', 'job_files', {
      ...byId,
      data: { original_name: 'changed.png' },
    });
    expect(response.status(), `update as ${caller}`).toBe(caller === 'anon' ? 401 : 403);
    expect((await response.json()).code, `update as ${caller}`).toBe('42501');
  }

  const inserts: [Account, Record<string, unknown>][] = [
    ['harbourline.manager', newFileRow('fixwell.manager', job.id)],
    ['harbourline.manager', newFileRow('harbourline.manager', job.id)],
    ['fixwell.dispatcher', newFileRow('fixwell.dispatcher', theirs.id)],
    ['fixwell.dispatcher', newFileRow('harbourline.dispatcher', theirs.id)],
    ['fixwell.tech2', newFileRow('fixwell.tech2', job.id)],
  ];
  for (const [caller, row] of inserts) {
    const response = await rest(request, caller, 'POST', 'job_files', {
      data: { ...row, uploaded_by: userId(caller) },
    });
    expect((await response.json()).code, `insert as ${caller}`).toBe('42501');
  }

  expect(await fileRows(request, 'fixwell.manager', job.id)).toMatchObject([
    { id: file.id, original_name: file.original_name },
  ]);
  expect(await fileRows(request, 'harbourline.manager', theirs.id)).toEqual([]);
});

test('eleven uploads cannot be reserved in one call', async ({ request, jobs }) => {
  const caller = 'harbourline.tech2';
  const first = await jobs({ company: 'harbourline', assignee: caller });
  const second = await jobs({ company: 'harbourline', assignee: caller });

  // Over two jobs, as one job takes ten files at most.
  const response = await rest(request, caller, 'POST', 'job_files', {
    data: Array.from({ length: 11 }, (_, i) => newFileRow(caller, (i < 6 ? first : second).id)),
  });
  // PostgREST answers a custom error code with 500, so the code is what says why.
  expect(await response.json()).toMatchObject({
    code: 'P0007',
    message: 'finish or remove your unfinished uploads first',
  });
  expect(await fileRows(request, caller, first.id)).toEqual([]);
  expect(await fileRows(request, caller, second.id)).toEqual([]);
});

// Harbourline, so that the files held here do not add to what the other tests use of Fixwell's
// allowance while they run side by side.
test('an eleventh file on a job is refused by the app', async ({ page, request, jobs }) => {
  const job = await jobs({ company: 'harbourline' });
  const caller = 'harbourline.dispatcher';
  for (let i = 0; i < 10; i += 1) await addFile(request, caller, job.id);

  await signInAs(page, caller);
  await page.goto(job.path);
  await expectScreen(page, job.title);
  await page
    .getByLabel('Add a file')
    .setInputFiles({ name: 'eleventh.png', mimeType: 'image/png', buffer: PNG });
  await page.getByRole('button', { name: 'Upload' }).click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'A job can have up to 10 files.' }),
  ).toBeVisible();

  expect(await fileRows(request, caller, job.id)).toHaveLength(10);
  expect(await storage.list(request, caller, 'harbourline', job.id)).toHaveLength(10);
});
