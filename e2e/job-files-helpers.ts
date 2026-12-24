/**
 * Job files through the Storage and REST APIs with a demo user's own token, and jobs that are
 * removed, files first, when their test ends.
 */
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, APIResponse } from '@playwright/test';
import { PNG, samplePdf } from '../scripts/seed-job-files.mjs';
import { expect, test as base } from './fixtures';
import { uniqueMarker, type Account } from './helpers';
import { localEnv, sessionOf } from './webhook-helpers';

export { PNG };
export const PDF: Buffer = samplePdf();
/** A JPEG of one grey pixel. */
export const JPEG = Buffer.from(
  'ffd8ffe000104a46494600010100000100010000ffdb004300' +
    '01'.repeat(64) +
    'ffc0000b080001000101011100' +
    'ffc40014000100000000000000000000000000000000' +
    'ffc40014100100000000000000000000000000000000' +
    'ffda0008010100003f003fffd9',
  'hex',
);
/** A lossless WebP of one pixel. */
export const WEBP = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
export const HTML = Buffer.from('<!doctype html><script>alert(1)</script>');
export const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
);
/** Starts as a PNG and goes on as HTML. */
export const POLYGLOT = Buffer.concat([PNG.subarray(0, 8), HTML]);
/** One byte over 5 MB, with a PNG's signature. */
export const tooLarge = () => {
  const buffer = Buffer.alloc(5 * 1024 * 1024 + 1);
  PNG.copy(buffer, 0, 0, 8);
  return buffer;
};

export type Company = 'fixwell' | 'harbourline';
/** Who calls the API; `anon` has the publishable key alone. */
export type Caller = Account | 'anon';

// The ids of supabase/seed.sql.
const PREFIX: Record<Company, string> = { fixwell: '11111111', harbourline: '22222222' };
export const companyId = (company: Company) => `${PREFIX[company]}-0000-4000-8000-000000000000`;
/** The user id of a demo account. */
export function userId(account: Account): string {
  const [company, role] = account.split('.') as [Company, string];
  const n = { manager: 2, dispatcher: 3, tech1: 4, tech2: 5 }[role];
  return `${PREFIX[company]}-0000-4000-8000-00000000000${n}`;
}

export const supabaseUrl = (path: string) => `${localEnv('SUPABASE_URL')}${path}`;

async function headersOf(request: APIRequestContext, caller: Caller) {
  return caller === 'anon'
    ? { apikey: localEnv('SUPABASE_PUBLISHABLE_KEY') }
    : sessionOf(request, caller);
}

/** A call of the REST API of a table, as `caller`. */
export async function rest(
  request: APIRequestContext,
  caller: Caller,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  table: 'jobs' | 'job_files',
  {
    params,
    data,
  }: {
    params?: Record<string, string>;
    data?: Record<string, unknown> | Record<string, unknown>[];
  } = {},
) {
  return request.fetch(supabaseUrl(`/rest/v1/${table}`), {
    method,
    headers: { ...(await headersOf(request, caller)), Prefer: 'return=representation' },
    params,
    data,
  });
}

export type FileRow = {
  id: string;
  company_id: string;
  job_id: string;
  object_path: string;
  original_name: string;
  content_type: string;
  size_bytes: number;
  uploaded_by: string;
};

export async function fileRows(
  request: APIRequestContext,
  caller: Account,
  jobId: string,
): Promise<FileRow[]> {
  const response = await rest(request, caller, 'GET', 'job_files', {
    params: { select: '*', job_id: `eq.${jobId}`, order: 'created_at' },
  });
  expect(response.status(), `reading job_files as ${caller}`).toBe(200);
  return response.json();
}

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

/** The row the app would add for a file, as `account`'s own. */
export function newFileRow(
  account: Account,
  jobId: string,
  { type = 'image/png', bytes = PNG }: { type?: string; bytes?: Buffer } = {},
): FileRow {
  const company = account.split('.')[0] as Company;
  const id = randomUUID();
  return {
    id,
    company_id: companyId(company),
    job_id: jobId,
    object_path: `${companyId(company)}/${jobId}/${id}.${EXTENSIONS[type]}`,
    original_name: `${uniqueMarker()}.${EXTENSIONS[type]}`,
    content_type: type,
    size_bytes: bytes.length,
    uploaded_by: userId(account),
  };
}

/** The path as one segment of the URL, so that no client tidies `..` away before it is sent. */
const objectUrl = (route: string, path: string) =>
  supabaseUrl(`/storage/v1/object/${route}job-files/${encodeURIComponent(path)}`);

export const storage = {
  async upload(
    request: APIRequestContext,
    caller: Caller,
    path: string,
    bytes: Buffer,
    type: string,
    { method = 'POST', upsert = false }: { method?: 'POST' | 'PUT'; upsert?: boolean } = {},
  ) {
    return request.fetch(objectUrl('', path), {
      method,
      headers: {
        ...(await headersOf(request, caller)),
        'content-type': type,
        'x-upsert': String(upsert),
      },
      data: bytes,
    });
  },

  async download(request: APIRequestContext, caller: Caller, path: string) {
    return request.get(objectUrl('authenticated/', path), {
      headers: await headersOf(request, caller),
    });
  },

  async sign(request: APIRequestContext, caller: Caller, path: string, expiresIn = 60) {
    return request.post(objectUrl('sign/', path), {
      headers: await headersOf(request, caller),
      data: { expiresIn },
    });
  },

  async signUpload(request: APIRequestContext, caller: Caller, path: string) {
    return request.post(objectUrl('upload/sign/', path), {
      headers: await headersOf(request, caller),
    });
  },

  /** The names stored under a job, as far as `caller` is shown them. */
  async list(request: APIRequestContext, caller: Caller, company: Company, jobId: string) {
    const response = await request.post(supabaseUrl('/storage/v1/object/list/job-files'), {
      headers: await headersOf(request, caller),
      data: { prefix: `${companyId(company)}/${jobId}`, limit: 100, offset: 0 },
    });
    expect(response.status(), `listing as ${caller}`).toBe(200);
    return ((await response.json()) as { name: string }[]).map((object) => object.name).sort();
  },

  /** A refused removal is no error: the answer lists what was removed. */
  async remove(request: APIRequestContext, caller: Caller, paths: string[]) {
    return request.delete(supabaseUrl('/storage/v1/object/job-files'), {
      headers: await headersOf(request, caller),
      data: { prefixes: paths },
    });
  },
};

/** Storage answers a refusal with 400 and says in the body what it was. */
export async function expectStorageRefusal(response: APIResponse, code: string, what: string) {
  expect(response.status(), what).toBe(400);
  expect(await response.json(), what).toMatchObject({ statusCode: code });
}

/** Turns the answer of `storage.sign` into the address a visitor would follow. */
export async function signedUrl(response: APIResponse): Promise<string> {
  expect(response.status(), 'signing a link').toBe(200);
  const { signedURL } = (await response.json()) as { signedURL: string };
  return supabaseUrl(`/storage/v1${signedURL}`);
}

/** The row, then the object, as the app does it. */
export async function addFile(
  request: APIRequestContext,
  account: Account,
  jobId: string,
  { name, ...options }: { type?: string; bytes?: Buffer; name?: string } = {},
): Promise<FileRow> {
  const made = newFileRow(account, jobId, options);
  const row = { ...made, original_name: name ?? made.original_name };
  const added = await rest(request, account, 'POST', 'job_files', { data: row });
  expect(added.status(), 'adding the row of a file').toBe(201);
  const uploaded = await storage.upload(
    request,
    account,
    row.object_path,
    options.bytes ?? PNG,
    row.content_type,
  );
  expect(uploaded.status(), 'uploading a file').toBe(200);
  return row;
}

export type Job = { id: string; path: string; title: string };
type Jobs = (options?: { company?: Company; assignee?: Account | null }) => Promise<Job>;

/** Objects first: those of a deleted job count against the company until the bucket is emptied. */
async function removeJob(request: APIRequestContext, company: Company, id: string) {
  const manager: Account = `${company}.manager`;
  const found = await rest(request, manager, 'GET', 'jobs', { params: { id: `eq.${id}` } });
  // A test that deletes its job had to remove the files before.
  if (((await found.json()) as unknown[]).length === 0) return;
  const files = await fileRows(request, manager, id);
  if (files.length > 0) {
    const removed = await storage.remove(
      request,
      manager,
      files.map((file) => file.object_path),
    );
    expect(removed.status(), 'removing the objects of a test').toBe(200);
  }
  expect(await storage.list(request, manager, company, id), 'objects left behind').toEqual([]);
  const rows = await rest(request, manager, 'DELETE', 'job_files', {
    params: { job_id: `eq.${id}` },
  });
  expect(rows.ok(), 'deleting the file rows of a test').toBe(true);
  expect(await fileRows(request, manager, id), 'file rows left behind').toEqual([]);
  const job = await rest(request, manager, 'DELETE', 'jobs', { params: { id: `eq.${id}` } });
  expect(await job.json(), 'deleting the job of a test').toHaveLength(1);
}

export const test = base.extend<{ jobs: Jobs }>({
  /** Makes jobs of its own for a test, by default Fixwell's and assigned to technician one. */
  jobs: async ({ request }, provide) => {
    const made: [Company, string][] = [];
    await provide(async ({ company = 'fixwell', assignee } = {}) => {
      const id = randomUUID();
      const title = `${uniqueMarker()} Files job`;
      const technician = assignee === undefined ? (`${company}.tech1` as const) : assignee;
      const response = await rest(request, `${company}.dispatcher`, 'POST', 'jobs', {
        data: {
          id,
          company_id: companyId(company),
          title,
          service_type: 'electrical',
          status: technician ? 'assigned' : 'scheduled',
          address: '1 Test Quay, Northbay',
          assigned_to: technician ? userId(technician) : null,
        },
      });
      expect(response.status(), 'creating a job').toBe(201);
      made.push([company, id]);
      return { id, path: `/jobs/${id}`, title };
    });
    for (const [company, id] of made) await removeJob(request, company, id);
  },
});
