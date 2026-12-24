import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '@/lib/auth/session';
import { createClient } from '@/lib/supabase/server';
import { COMPANY_ID, fakeSupabase, formData } from '@/test/fake-supabase';
import { createInquiry, createJobFromInquiry, deleteInquiry, updateInquiryStatus } from './actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

const ID = '11111111-1111-4000-8000-000000000001';
const JOB_ID = '11111111-2222-4000-8000-000000000009';
const NOT_ALLOWED = { ok: false, error: 'Not allowed.' };
const NOT_FOUND = { ok: false, error: 'Not found.' };
const FAILED = { ok: false, error: 'Something went wrong. Please try again.' };

const inquiry = {
  customerName: 'Avery Pemberton',
  customerEmail: '',
  customerPhone: '555-0110',
  serviceType: 'plumbing',
  source: 'phone',
  message: 'Water under the sink.',
};
const CHANGED = {
  ok: false,
  error: 'This inquiry changed while you were editing. Reload the page and try again.',
};
const VERSION = '2027-07-01T09:30:00.123456+00:00';
const LATER = '2027-07-01T09:31:00.654321+00:00';
const job = { inquiryId: ID, title: 'Fix the sink', address: '1 Quay, Northbay' };

let supabase: ReturnType<typeof fakeSupabase>;
function signedInAs(role: Role | null) {
  supabase = fakeSupabase(role);
  vi.mocked(createClient).mockResolvedValue(supabase.client);
}

beforeEach(() => {
  vi.clearAllMocks();
  signedInAs('manager');
});

afterEach(() => {
  vi.restoreAllMocks();
});

const actions = [
  { name: 'createInquiry', action: createInquiry, fields: inquiry, hidden: ['technician'] },
  {
    name: 'updateInquiryStatus',
    action: updateInquiryStatus,
    fields: { id: ID, status: 'closed', updatedAt: VERSION },
    hidden: ['technician'],
  },
  {
    name: 'deleteInquiry',
    action: deleteInquiry,
    fields: { id: ID },
    hidden: ['technician', 'dispatcher'],
  },
  {
    name: 'createJobFromInquiry',
    action: createJobFromInquiry,
    fields: job,
    hidden: ['technician'],
  },
];

describe.each(actions)('$name', ({ action, fields, hidden }) => {
  it.each([...hidden, null])('refuses %s without writing', async (role) => {
    signedInAs(role as Role | null);

    expect(await action(null, formData(fields as Record<string, string>))).toEqual(NOT_ALLOWED);
    expect(supabase.queries).toEqual([]);
    expect(redirect).not.toHaveBeenCalled();
  });

  it('returns field errors for invalid input without writing', async () => {
    const result = await action(null, formData({ id: 'x', inquiryId: 'x' }));

    expect(result).toMatchObject({ ok: false, error: 'Check the highlighted fields.' });
    expect(result).toHaveProperty('fieldErrors');
    expect(supabase.queries).toEqual([]);
  });
});

describe('createInquiry', () => {
  it('writes into the company of the session, whatever the form says', async () => {
    signedInAs('dispatcher');
    supabase.respond('inquiries.insert', { data: { id: ID } });

    await expect(
      createInquiry(null, formData({ ...inquiry, company_id: 'another', companyId: 'another' })),
    ).rejects.toThrow(`redirect:/inquiries/${ID}`);
    expect(supabase.writes()).toEqual([
      expect.objectContaining({
        table: 'inquiries',
        values: {
          company_id: COMPANY_ID,
          customer_name: 'Avery Pemberton',
          customer_email: null,
          customer_phone: '555-0110',
          service_type: 'plumbing',
          source: 'phone',
          message: 'Water under the sink.',
        },
      }),
    ]);
    expect(revalidatePath).toHaveBeenCalledWith('/inquiries');
  });

  it('logs a database error without user data and answers in general terms', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    supabase.respond('inquiries.insert', {
      error: { code: '23514', message: 'row contains Avery Pemberton' },
    });

    expect(await createInquiry(null, formData(inquiry))).toEqual(FAILED);
    expect(log).toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toContain('Avery');
  });
});

describe.each([
  {
    name: 'updateInquiryStatus',
    action: updateInquiryStatus,
    fields: { id: ID, status: 'closed', updatedAt: VERSION },
    key: 'inquiries.update' as const,
    version: { updated_at: VERSION },
  },
  {
    name: 'deleteInquiry',
    action: deleteInquiry,
    fields: { id: ID },
    key: 'inquiries.delete' as const,
    version: {},
  },
])('$name', ({ action, fields, key, version }) => {
  it('answers Not found when no row was affected', async () => {
    supabase.respond(key, { data: [] });

    expect(await action(null, formData(fields as Record<string, string>))).toEqual(NOT_FOUND);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('filters on the id and the company of the session', async () => {
    supabase.respond(key, { data: [{ id: ID }] });

    await action(null, formData(fields as Record<string, string>)).catch(() => {});

    expect(supabase.writes()[0]?.filters).toEqual({ id: ID, company_id: COMPANY_ID, ...version });
    expect(revalidatePath).toHaveBeenCalledWith('/inquiries');
  });
});

describe('updateInquiryStatus on a stale page', () => {
  const save = (updatedAt: string) =>
    updateInquiryStatus(null, formData({ id: ID, status: 'closed', updatedAt }));

  it('refuses a form that is older than the inquiry', async () => {
    supabase.respond('inquiries.update', { data: [] });
    supabase.respond('inquiries.select', { data: { updated_at: LATER } });

    expect(await save(VERSION)).toEqual(CHANGED);
    expect(supabase.queries.at(-1)?.filters).toEqual({ id: ID, company_id: COMPANY_ID });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('asks for a timestamp as the version', async () => {
    expect(await save('yesterday')).toHaveProperty('fieldErrors.updatedAt');
    expect(supabase.queries).toEqual([]);
  });
});

describe('createJobFromInquiry', () => {
  const convert = () => createJobFromInquiry(null, formData(job));
  const seen = () => supabase.respond('inquiries.select', { data: { id: ID } });
  const answer = (result: Parameters<typeof supabase.respondRpc>[1]) =>
    supabase.respondRpc('create_job_from_inquiry', result);
  const refusal = (message: string) => answer({ error: { code: '23514', message } });

  it('answers Not found for an inquiry the company does not have, without converting', async () => {
    expect(await convert()).toEqual(NOT_FOUND);
    expect(supabase.queries[0]?.filters).toEqual({ id: ID, company_id: COMPANY_ID });
    expect(supabase.calls).toEqual([]);
  });

  it('creates the job through the database function and opens it', async () => {
    seen();
    answer({ data: JOB_ID });

    await expect(convert()).rejects.toThrow(`redirect:/jobs/${JOB_ID}`);
    expect(supabase.calls).toEqual([
      {
        name: 'create_job_from_inquiry',
        // No schedule: the argument is left out, so that the default of the function applies.
        args: { p_inquiry_id: ID, p_title: 'Fix the sink', p_address: '1 Quay, Northbay' },
      },
    ]);
    expect(supabase.writes()).toEqual([]);
    expect(revalidatePath).toHaveBeenCalledWith(`/inquiries/${ID}`);
    expect(revalidatePath).toHaveBeenCalledWith('/jobs');
  });

  it('answers Not found when the function does not find the inquiry', async () => {
    seen();
    answer({ data: null });

    expect(await convert()).toEqual(NOT_FOUND);
    expect(redirect).not.toHaveBeenCalled();
  });

  it('says so when the inquiry is already converted or closed', async () => {
    seen();
    refusal('inquiry is already converted or closed');

    expect(await convert()).toEqual({
      ok: false,
      error: 'This inquiry is already converted or closed.',
    });
    expect(redirect).not.toHaveBeenCalled();
  });

  it.each([
    ['title', 'jobs_title_check'],
    ['address', 'jobs_address_check'],
  ])('puts a refused %s on its field', async (field, constraint) => {
    seen();
    refusal(`new row for relation "jobs" violates check constraint "${constraint}"`);

    expect(await convert()).toMatchObject({
      ok: false,
      error: 'Check the highlighted fields.',
      fieldErrors: { [field]: [expect.any(String)] },
    });
  });

  it.each([
    { code: '23514', message: 'another check' },
    { code: '42501', message: 'new row violates row-level security policy' },
  ])('answers in general terms for %o', async (error) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    seen();
    answer({ error });

    expect(await convert()).toEqual(FAILED);
    expect(JSON.stringify(log.mock.calls)).not.toContain(error.message);
  });
});

describe('deleteInquiry of an inquiry with a decided reply', () => {
  const KEPT = { ok: false, error: 'This inquiry has a decided reply and cannot be deleted.' };
  const run = () => deleteInquiry(null, formData({ id: ID }));

  beforeEach(() => {
    supabase.respond('inquiries.delete', { data: [] });
    supabase.respond('inquiries.select', { data: { id: ID } });
    supabase.respond('reply_drafts.select', { data: { id: 'draft-1' } });
  });

  it('says why it stays', async () => {
    expect(await run()).toEqual(KEPT);
    expect(supabase.queries.slice(1).map(({ table, filters }) => ({ table, filters }))).toEqual([
      { table: 'inquiries', filters: { id: ID, company_id: COMPANY_ID } },
      {
        table: 'reply_drafts',
        filters: { inquiry_id: ID, company_id: COMPANY_ID, 'status.neq': 'pending' },
      },
    ]);
    expect(redirect).not.toHaveBeenCalled();
  });

  it.each(['inquiries.select', 'reply_drafts.select'] as const)(
    'answers Not found when %s finds nothing',
    async (key) => {
      supabase.respond(key, { data: null });

      expect(await run()).toEqual(NOT_FOUND);
    },
  );

  it.each(['inquiries.select', 'reply_drafts.select'] as const)(
    'reports a failure of %s',
    async (key) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      supabase.respond(key, { error: { code: 'XX000', message: 'no' } });

      expect(await run()).toEqual(FAILED);
    },
  );
});

describe('a company at its demo limit', () => {
  const LIMIT = {
    ok: false,
    error: 'This demo company has reached its limit. It is cleared with the nightly reset.',
  };
  const full = { error: { code: 'P0009', message: 'this company has reached its demo limit' } };

  it('is told so when an inquiry is created', async () => {
    supabase.respond('inquiries.insert', full);

    expect(await createInquiry(null, formData(inquiry))).toEqual(LIMIT);
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });

  it('is told so when an inquiry is made into a job', async () => {
    supabase.respond('inquiries.select', { data: { id: ID } });
    supabase.respondRpc('create_job_from_inquiry', full);

    expect(await createJobFromInquiry(null, formData(job))).toEqual(LIMIT);
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });
});
