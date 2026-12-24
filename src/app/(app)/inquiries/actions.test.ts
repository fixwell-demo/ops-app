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
  it('answers Not found for an inquiry the company does not have', async () => {
    expect(await createJobFromInquiry(null, formData(job))).toEqual(NOT_FOUND);
    expect(supabase.writes()).toEqual([]);
  });

  it('creates the linked job, converts the inquiry and opens the job', async () => {
    supabase.respond('inquiries.select', { data: { id: ID, service_type: 'electrical' } });
    supabase.respond('jobs.insert', { data: { id: JOB_ID } });
    supabase.respond('inquiries.update', { data: [{ id: ID }] });

    await expect(createJobFromInquiry(null, formData(job))).rejects.toThrow(
      `redirect:/jobs/${JOB_ID}`,
    );
    expect(supabase.writes()).toEqual([
      expect.objectContaining({
        table: 'jobs',
        values: {
          company_id: COMPANY_ID,
          inquiry_id: ID,
          service_type: 'electrical',
          title: 'Fix the sink',
          address: '1 Quay, Northbay',
        },
      }),
      expect.objectContaining({
        table: 'inquiries',
        values: { status: 'converted' },
        filters: { id: ID, company_id: COMPANY_ID },
      }),
    ]);
    expect(revalidatePath).toHaveBeenCalledWith('/jobs');
  });

  it('still opens the job when only the status change fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    supabase.respond('inquiries.select', { data: { id: ID, service_type: 'electrical' } });
    supabase.respond('jobs.insert', { data: { id: JOB_ID } });
    supabase.respond('inquiries.update', { data: [] });

    // Answering with an error would invite a second job for the same inquiry.
    await expect(createJobFromInquiry(null, formData(job))).rejects.toThrow(
      `redirect:/jobs/${JOB_ID}`,
    );
  });
});
