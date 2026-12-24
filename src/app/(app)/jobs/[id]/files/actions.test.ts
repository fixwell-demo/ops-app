import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '@/lib/auth/session';
import { createClient } from '@/lib/supabase/server';
import { COMPANY_ID, fakeSupabase, formData } from '@/test/fake-supabase';
import { deleteJobFile, getJobFileUrl, uploadJobFile } from './actions';

vi.mock('next/headers', () => ({ headers: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

const JOB = '11111111-2222-4000-8000-000000000001';
const FILE = '11111111-5555-4000-8000-000000000001';
const STORED_PATH = `${COMPANY_ID}/${JOB}/${FILE}.png`;
const NOT_ALLOWED = { ok: false, error: 'Not allowed.' };
const NOT_FOUND = { ok: false, error: 'Not found.' };
const FAILED = { ok: false, error: 'Something went wrong. Please try again.' };
const CANNOT_DELETE = { ok: false, error: 'This file cannot be deleted.' };
const ROLES: Role[] = ['admin', 'manager', 'dispatcher', 'technician'];

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
const PDF = [...Buffer.from('%PDF-1.4\n')];
const FIVE_MB = 5 * 1024 * 1024;

const fileOf = (
  bytes: number[] | Uint8Array<ArrayBuffer>,
  name = 'photo.png',
  type = 'image/png',
) => new File([new Uint8Array(bytes)], name, { type });

function upload(file: File | string = fileOf(PNG), jobId = JOB) {
  const form = new FormData();
  form.set('jobId', jobId);
  form.set('file', file);
  return uploadJobFile(null, form);
}

let supabase: ReturnType<typeof fakeSupabase>;
let logged: ReturnType<typeof vi.spyOn>;

function signedInAs(role: Role | null) {
  supabase = fakeSupabase(role);
  vi.mocked(createClient).mockResolvedValue(supabase.client);
  supabase.respond('jobs.select', {
    data: { id: JOB, company_id: COMPANY_ID, status: 'scheduled' },
  });
  supabase.respond('job_files.select', {
    data: {
      job_id: JOB,
      object_path: STORED_PATH,
      original_name: 'tap <1>.png',
      content_type: 'image/png',
    },
  });
  supabase.respond('job_files.delete', { data: [{ id: FILE }] });
  supabase.respondStorage('createSignedUrl', {
    data: { signedUrl: 'http://storage.invalid/signed?token=t' },
  });
}

const from = (address: string) =>
  vi
    .mocked(headers)
    .mockResolvedValue(
      new Headers({ 'x-forwarded-for': address }) as Awaited<ReturnType<typeof headers>>,
    );

// The limits live as long as the module: every test starts well past the window of the last.
let clock = Date.parse('2027-01-01T00:00:00Z');

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime((clock += 3_600_000));
  from('203.0.113.7');
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  signedInAs('dispatcher');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const actions = [
  { name: 'uploadJobFile', run: () => upload() },
  { name: 'getJobFileUrl', run: () => getJobFileUrl(null, formData({ id: FILE })) },
  { name: 'deleteJobFile', run: () => deleteJobFile(null, formData({ id: FILE })) },
];

describe.each(actions)('$name', ({ run }) => {
  it('refuses a visitor without a session, touching no table and no file', async () => {
    signedInAs(null);

    expect(await run()).toEqual(NOT_ALLOWED);
    expect(supabase.log).toEqual([]);
  });

  it.each(ROLES)('is open to a %s', async (role) => {
    signedInAs(role);

    expect(await run()).toMatchObject({ ok: true });
  });
});

describe('uploadJobFile', () => {
  it('adds the row first and then the object at its path', async () => {
    expect(await upload(fileOf(PDF, '../scan.png', 'image/png'))).toEqual({ ok: true });

    expect(supabase.log).toEqual(['jobs.select', 'job_files.insert', 'storage.upload']);
    expect(supabase.queries[0].filters).toEqual({ id: JOB, company_id: COMPANY_ID });
    const row = supabase.queries[1].values as Record<string, string>;
    expect(row.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(row).toEqual({
      id: row.id,
      company_id: COMPANY_ID,
      job_id: JOB,
      // The type of the bytes, not the one declared or the one the name suggests.
      object_path: `${COMPANY_ID}/${JOB}/${row.id}.pdf`,
      content_type: 'application/pdf',
      original_name: 'scan.pdf',
      size_bytes: PDF.length,
      uploaded_by: 'user-1',
    });
    const [{ bucket, args }] = supabase.storageCalls;
    expect(bucket).toBe('job-files');
    expect(args).toEqual([
      row.object_path,
      new Uint8Array(PDF),
      { contentType: 'application/pdf', upsert: false, cacheControl: '60' },
    ]);
    expect(revalidatePath).toHaveBeenCalledWith(`/jobs/${JOB}`);
  });

  it('lists a document by what it is, not by the ending it came with', async () => {
    await upload(fileOf(PDF, 'invoice.html', 'text/html'));

    expect(supabase.queries[1].values).toMatchObject({ original_name: 'invoice.pdf' });
  });

  it('says that unfinished uploads are in the way', async () => {
    supabase.respond('job_files.insert', {
      error: { code: 'P0007', message: 'finish or remove your unfinished uploads first' },
    });

    expect(await upload()).toEqual({
      ok: false,
      error: 'You have unfinished uploads. Remove them or wait a moment, then try again.',
    });
    expect(supabase.storageCalls).toEqual([]);
  });

  it('leaves no row behind when the upload to a done job fails', async () => {
    supabase.respond('jobs.select', {
      data: { id: JOB, company_id: COMPANY_ID, status: 'done' },
    });
    supabase.respondStorage('upload', { error: { statusCode: '500', message: 'down' } });

    expect(await upload()).toEqual(FAILED);

    expect(supabase.log.at(-1)).toBe('job_files.delete');
    // The row went, so there is nothing for the page to show.
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    ['png', 'image/png', PNG],
    ['jpg', 'image/jpeg', [0xff, 0xd8, 0xff, 0xe0]],
    ['webp', 'image/webp', [...Buffer.from('RIFF1234WEBPVP8 ')]],
  ])('names a %s by what it holds', async (ext, type, bytes) => {
    await upload(fileOf(bytes, 'x.bin', ''));

    expect(supabase.queries[1].values).toMatchObject({ content_type: type });
    expect(supabase.storageCalls[0].args[0]).toMatch(new RegExp(`\\.${ext}$`));
  });

  it('takes a file of exactly 5 MB', async () => {
    const bytes = new Uint8Array(FIVE_MB);
    bytes.set(PNG);

    expect(await upload(fileOf(bytes))).toEqual({ ok: true });
  });

  const tooLarge = new Uint8Array(FIVE_MB + 1);
  tooLarge.set(PNG);

  it.each([
    ['an empty file', fileOf([]), 'This file is empty.'],
    ['a file over 5 MB', fileOf(tooLarge), 'Files can be up to 5 MB.'],
    [
      'HTML named and declared as a PNG',
      fileOf([...Buffer.from('<!doctype html><p>')]),
      'Only JPEG, PNG, WebP and PDF files can be attached.',
    ],
    [
      'an SVG',
      fileOf([...Buffer.from('<svg/>')], 'a.svg', 'image/svg+xml'),
      'Only JPEG, PNG, WebP and PDF files can be attached.',
    ],
  ])('refuses %s without writing or uploading', async (_name, file, message) => {
    expect(await upload(file)).toEqual({ ok: false, error: message });
    expect(supabase.writes()).toEqual([]);
    expect(supabase.storageCalls).toEqual([]);
  });

  it.each([
    ['a job id that is none', () => upload(fileOf(PNG), 'x')],
    ['a field that is not a file', () => upload('photo.png')],
    ['no file at all', () => uploadJobFile(null, formData({ jobId: JOB }))],
    // What a browser sends for a file input left empty.
    ['no chosen file', () => upload(new File([], ''))],
    [
      'two files',
      () => {
        const form = formData({ jobId: JOB });
        form.append('file', fileOf(PNG));
        form.append('file', fileOf(PNG));
        return uploadJobFile(null, form);
      },
    ],
  ])('returns field errors for %s', async (_name, run) => {
    expect(await run()).toMatchObject({ ok: false, error: 'Check the highlighted fields.' });
    expect(supabase.log).toEqual([]);
  });

  it('answers "Not found." for a job the caller cannot see', async () => {
    supabase.respond('jobs.select', { data: null });

    expect(await upload()).toEqual(NOT_FOUND);
    expect(supabase.writes()).toEqual([]);
    expect(supabase.storageCalls).toEqual([]);
  });

  it('refuses a cancelled job', async () => {
    supabase.respond('jobs.select', {
      data: { id: JOB, company_id: COMPANY_ID, status: 'cancelled' },
    });

    expect(await upload()).toEqual({
      ok: false,
      error: 'Files cannot be added to a cancelled job.',
    });
    expect(supabase.writes()).toEqual([]);
    expect(supabase.storageCalls).toEqual([]);
  });

  it.each([
    ['P0004', 'A job can have up to 10 files.'],
    ['P0006', 'This company has reached its file limit. Files are cleared with the nightly reset.'],
    ['42501', 'Not allowed.'],
    ['08006', FAILED.error],
  ])('answers a row refused with %s, uploading nothing', async (code, message) => {
    supabase.respond('job_files.insert', { error: { code, message: 'refused' } });

    expect(await upload()).toEqual({ ok: false, error: message });
    expect(supabase.storageCalls).toEqual([]);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('takes the row back when the upload fails', async () => {
    supabase.respondStorage('upload', { error: { statusCode: '500', message: 'secret-name' } });

    expect(await upload(fileOf(PNG, 'secret-name.png'))).toEqual(FAILED);

    expect(supabase.log).toEqual([
      'jobs.select',
      'job_files.insert',
      'storage.upload',
      'job_files.delete',
    ]);
    const row = supabase.queries[1].values as { id: string };
    expect(supabase.queries[2].filters).toEqual({ id: row.id, company_id: COMPANY_ID });
    expect(JSON.stringify(logged.mock.calls)).not.toContain('secret-name');
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('shows the row that could not be taken back', async () => {
    supabase.respondStorage('upload', { error: { statusCode: '500', message: 'down' } });
    supabase.respond('job_files.delete', { data: [] });

    expect(await upload()).toEqual(FAILED);
    expect(revalidatePath).toHaveBeenCalledWith(`/jobs/${JOB}`);
  });
});

describe('getJobFileUrl', () => {
  const sign = (fields: Record<string, string> = { id: FILE }) =>
    getJobFileUrl(null, formData(fields));

  it('signs the path of the row for 60 seconds, as a download under its name', async () => {
    const result = await sign({ id: FILE, path: 'another/path.png', expiresIn: '3600' });

    expect(result).toEqual({ ok: true, url: 'http://storage.invalid/signed?token=t' });
    expect(supabase.queries[0].filters).toEqual({ id: FILE, company_id: COMPANY_ID });
    expect(supabase.storageCalls).toEqual([
      {
        bucket: 'job-files',
        method: 'createSignedUrl',
        args: [STORED_PATH, 60, { download: 'tap <1>.png' }],
      },
    ]);
    expect(logged).not.toHaveBeenCalled();
  });

  it('cleans the stored name again: the row may have been written without the app', async () => {
    supabase.respond('job_files.select', {
      data: {
        job_id: JOB,
        object_path: STORED_PATH,
        original_name: '../a\u0000b.png',
        content_type: 'image/png',
      },
    });

    await sign();

    expect(supabase.storageCalls[0].args[2]).toEqual({ download: 'ab.png' });
  });

  it.each([
    ['invoice.html', 'application/pdf', 'invoice.pdf'],
    ['before-the-repair.exe', 'image/png', 'before-the-repair.png'],
    ['x.pdf.exe', 'application/pdf', 'x.pdf'],
    ['run.hta', 'image/jpeg', 'run.jpg'],
  ])('saves a row named %s of %s as %s', async (original_name, content_type, saved) => {
    supabase.respond('job_files.select', {
      data: { job_id: JOB, object_path: STORED_PATH, original_name, content_type },
    });

    await sign();

    expect(supabase.storageCalls[0].args[2]).toEqual({ download: saved });
  });

  it('answers "Not found." for a file the caller cannot see, signing nothing', async () => {
    supabase.respond('job_files.select', { data: null });

    expect(await sign()).toEqual(NOT_FOUND);
    expect(supabase.storageCalls).toEqual([]);
  });

  it.each([
    ['404', NOT_FOUND],
    ['500', FAILED],
  ])('answers a signing error %s', async (statusCode, answer) => {
    supabase.respondStorage('createSignedUrl', { error: { statusCode, message: 'no' } });

    expect(await sign()).toEqual(answer);
  });

  it('checks the id', async () => {
    expect(await sign({ id: '../x' })).toMatchObject({ ok: false });
    expect(supabase.log).toEqual([]);
  });
});

describe('deleteJobFile', () => {
  const remove = (id = FILE) => deleteJobFile(null, formData({ id }));

  it('removes the object and then the row', async () => {
    expect(await remove()).toEqual({ ok: true });

    expect(supabase.log).toEqual(['job_files.select', 'storage.remove', 'job_files.delete']);
    expect(supabase.storageCalls[0].args).toEqual([[STORED_PATH]]);
    expect(supabase.queries[1].filters).toEqual({ id: FILE, company_id: COMPANY_ID });
    expect(revalidatePath).toHaveBeenCalledWith(`/jobs/${JOB}`);
  });

  it('says so when the row-level rule deletes nothing', async () => {
    supabase.respondStorage('remove', { data: [] });
    supabase.respond('job_files.delete', { data: [] });

    expect(await remove()).toEqual(CANNOT_DELETE);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('keeps the row when the object could not be removed', async () => {
    supabase.respondStorage('remove', { error: { statusCode: '500', message: 'down' } });

    expect(await remove()).toEqual(FAILED);
    expect(supabase.writes()).toEqual([]);
  });

  it('answers "Not found." for a file the caller cannot see', async () => {
    supabase.respond('job_files.select', { data: null });

    expect(await remove()).toEqual(NOT_FOUND);
    expect(supabase.storageCalls).toEqual([]);
    expect(supabase.writes()).toEqual([]);
  });

  it('checks the id', async () => {
    expect(await remove('x')).toMatchObject({ ok: false });
    expect(supabase.log).toEqual([]);
  });
});

describe.each([
  { name: 'uploadJobFile', limit: 10, run: () => upload() },
  { name: 'getJobFileUrl', limit: 60, run: () => getJobFileUrl(null, formData({ id: FILE })) },
  { name: 'deleteJobFile', limit: 30, run: () => deleteJobFile(null, formData({ id: FILE })) },
])('$name, $limit a minute', ({ limit, run }) => {
  const TOO_MANY = { ok: false, error: 'Too many requests. Try again in a minute.' };
  const use = async () => {
    for (let i = 0; i < limit; i += 1) expect(await run()).toMatchObject({ ok: true });
    supabase.log.length = 0;
  };

  it('is limited per user, whatever the address, before any table or file is touched', async () => {
    await use();
    from('198.51.100.9');

    expect(await run()).toEqual(TOO_MANY);
    expect(supabase.log).toEqual([]);

    vi.setSystemTime(Date.now() + 60_000);
    expect(await run()).toMatchObject({ ok: true });
  });

  it('is limited per address, whoever is signed in', async () => {
    await use();
    supabase.userId = 'user-2';

    expect(await run()).toEqual(TOO_MANY);
    expect(supabase.log).toEqual([]);
  });
});
