import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '@/lib/auth/session';
import { createClient } from '@/lib/supabase/server';
import { COMPANY_ID, fakeSupabase, formData } from '@/test/fake-supabase';
import { deleteJob, updateJob, updateJobProgress } from './actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

const ID = '11111111-2222-4000-8000-000000000001';
const TECH = '11111111-0000-4000-8000-000000000004';
const NOT_ALLOWED = { ok: false, error: 'Not allowed.' };
const NOT_FOUND = { ok: false, error: 'Not found.' };
const BAD_STEP = { ok: false, error: 'That change is not allowed.' };
const CHANGED = {
  ok: false,
  error: 'This job changed while you were editing. Reload the page and try again.',
};
// As the database returns it, microseconds and all.
const VERSION = '2027-07-01T09:30:00.123456+00:00';
const LATER = '2027-07-01T09:31:00.654321+00:00';

const edit = {
  id: ID,
  title: 'Fix the sink',
  serviceType: 'plumbing',
  address: '1 Quay, Northbay',
  scheduledFor: '',
  assignedTo: '',
  status: 'scheduled',
  updatedAt: VERSION,
};
const progress = { id: ID, status: 'in_progress', notes: 'Started.', updatedAt: VERSION };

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
  { name: 'updateJob', action: updateJob, fields: edit, hidden: ['technician'] },
  {
    name: 'deleteJob',
    action: deleteJob,
    fields: { id: ID },
    hidden: ['technician', 'dispatcher'],
  },
  { name: 'updateJobProgress', action: updateJobProgress, fields: progress, hidden: [] },
];

describe.each(actions)('$name', ({ action, fields, hidden }) => {
  it.each([...hidden, null])('refuses %s without writing', async (role) => {
    signedInAs(role as Role | null);

    expect(await action(null, formData(fields as Record<string, string>))).toEqual(NOT_ALLOWED);
    expect(supabase.queries).toEqual([]);
    expect(redirect).not.toHaveBeenCalled();
  });

  it('returns field errors for invalid input without writing', async () => {
    const result = await action(null, formData({ id: 'x' }));

    expect(result).toMatchObject({ ok: false, error: 'Check the highlighted fields.' });
    expect(result).toHaveProperty('fieldErrors');
    expect(supabase.queries).toEqual([]);
  });
});

describe('deleteJob of a job with files', () => {
  const remove = () => deleteJob(null, formData({ id: ID }));

  it('asks for the files to be removed first', async () => {
    supabase.respond('jobs.delete', { error: { code: '23503', message: 'job has files' } });

    expect(await remove()).toEqual({ ok: false, error: "Remove this job's files first." });
    expect(redirect).not.toHaveBeenCalled();
  });

  it('keeps a job with a deposit as a record', async () => {
    supabase.respond('jobs.delete', { error: { code: '23503', message: 'job has a deposit' } });

    expect(await remove()).toEqual({
      ok: false,
      error: 'This job has a deposit and is kept as a record.',
    });
    expect(redirect).not.toHaveBeenCalled();
  });

  it('does not take another foreign key for that', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    supabase.respond('jobs.delete', {
      error: { code: '23503', message: 'violates foreign key constraint "x"' },
    });

    expect(await remove()).toEqual({
      ok: false,
      error: 'Something went wrong. Please try again.',
    });
  });
});

describe('updateJob', () => {
  const save = (change: Partial<typeof edit>) => updateJob(null, formData({ ...edit, ...change }));

  beforeEach(() => {
    supabase.respond('jobs.update', { data: [{ id: ID }] });
    supabase.respond('memberships.select', { data: { user_id: TECH } });
  });

  it.each([
    ['scheduled', TECH, 'assigned'],
    ['assigned', '', 'scheduled'],
    ['done', TECH, 'done'],
  ])('saves a %s job with assignee "%s" as %s', async (status, assignedTo, saved) => {
    expect(await save({ status, assignedTo })).toEqual({ ok: true });
    expect(supabase.writes()).toEqual([
      expect.objectContaining({
        table: 'jobs',
        values: expect.objectContaining({ status: saved, assigned_to: assignedTo || null }),
        filters: { id: ID, company_id: COMPANY_ID, updated_at: VERSION },
      }),
    ]);
    expect(revalidatePath).toHaveBeenCalledWith(`/jobs/${ID}`);
  });

  it('looks the assignee up as a technician of the same company', async () => {
    await save({ assignedTo: TECH });

    expect(supabase.queries[0]).toMatchObject({
      table: 'memberships',
      filters: { company_id: COMPANY_ID, user_id: TECH, role: 'technician' },
    });
  });

  it('refuses an assignee who is not one, without writing', async () => {
    supabase.respond('memberships.select', { data: null });

    expect(await save({ assignedTo: TECH })).toMatchObject({
      ok: false,
      fieldErrors: { assignedTo: ['Choose a technician from the list.'] },
    });
    expect(supabase.writes()).toEqual([]);
  });

  it('answers Not found when the job is gone', async () => {
    supabase.respond('jobs.update', { data: [] });

    expect(await save({})).toEqual(NOT_FOUND);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('refuses a form that is older than the job', async () => {
    supabase.respond('jobs.update', { data: [] });
    supabase.respond('jobs.select', { data: { updated_at: LATER } });

    expect(await save({})).toEqual(CHANGED);
    expect(supabase.queries.at(-1)?.filters).toEqual({ id: ID, company_id: COMPANY_ID });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('asks for a timestamp as the version', async () => {
    expect(await save({ updatedAt: 'yesterday' })).toHaveProperty('fieldErrors.updatedAt');
    expect(supabase.queries).toEqual([]);
  });
});

describe('deleteJob', () => {
  it('deletes within the company and returns to the list', async () => {
    supabase.respond('jobs.delete', { data: [{ id: ID }] });

    await expect(deleteJob(null, formData({ id: ID }))).rejects.toThrow('redirect:/jobs');
    expect(supabase.writes()[0]?.filters).toEqual({ id: ID, company_id: COMPANY_ID });
    expect(revalidatePath).toHaveBeenCalledWith('/jobs');
  });

  it('answers Not found when no row was affected', async () => {
    supabase.respond('jobs.delete', { data: [] });

    expect(await deleteJob(null, formData({ id: ID }))).toEqual(NOT_FOUND);
    expect(redirect).not.toHaveBeenCalled();
  });
});

describe('updateJobProgress', () => {
  const step = (status: string) => updateJobProgress(null, formData({ ...progress, status }));
  const currently = (status: string, updatedAt = VERSION) =>
    supabase.respond('jobs.select', { data: { status, updated_at: updatedAt } });

  beforeEach(() => {
    signedInAs('technician');
    supabase.respond('jobs.update', { data: [{ id: ID }] });
  });

  it.each([
    ['assigned', 'in_progress'],
    ['in_progress', 'done'],
  ])('moves %s to %s, sending only status and notes', async (from, to) => {
    currently(from);

    expect(await step(to)).toEqual({ ok: true });
    expect(supabase.writes()).toEqual([
      expect.objectContaining({
        values: { status: to, notes: 'Started.' },
        // The current status is a filter too, so a change made meanwhile is not overwritten.
        filters: { id: ID, company_id: COMPANY_ID, status: from, updated_at: VERSION },
      }),
    ]);
  });

  it.each([
    ['assigned', 'done'],
    ['scheduled', 'in_progress'],
    ['in_progress', 'in_progress'],
    ['done', 'in_progress'],
    ['done', 'done'],
    ['cancelled', 'in_progress'],
  ])('refuses %s to %s before writing', async (from, to) => {
    currently(from);

    expect(await step(to)).toEqual(BAD_STEP);
    expect(supabase.writes()).toEqual([]);
  });

  it('answers Not found for a job the caller cannot see', async () => {
    expect(await step('done')).toEqual(NOT_FOUND);
    expect(supabase.writes()).toEqual([]);
  });

  it('refuses a form that is older than the job, without writing', async () => {
    currently('assigned', LATER);

    expect(await step('in_progress')).toEqual(CHANGED);
    expect(supabase.writes()).toEqual([]);
  });

  it('refuses when the job changes between the read and the write', async () => {
    currently('assigned', LATER);
    supabase.respondOnce('jobs.select', { data: { status: 'assigned', updated_at: VERSION } });
    supabase.respond('jobs.update', { data: [] });

    expect(await step('in_progress')).toEqual(CHANGED);
  });

  it('answers Not found when the job goes between the read and the write', async () => {
    supabase.respondOnce('jobs.select', { data: { status: 'assigned', updated_at: VERSION } });
    supabase.respond('jobs.update', { data: [] });

    expect(await step('in_progress')).toEqual(NOT_FOUND);
  });

  it('explains a refusal by the database', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    currently('assigned');
    supabase.respond('jobs.update', { error: { code: '42501', message: 'nope' } });

    expect(await step('in_progress')).toEqual(BAD_STEP);
  });
});
