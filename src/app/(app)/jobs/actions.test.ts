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

const edit = {
  id: ID,
  title: 'Fix the sink',
  serviceType: 'plumbing',
  address: '1 Quay, Northbay',
  scheduledFor: '',
  assignedTo: '',
  status: 'scheduled',
};
const progress = { id: ID, status: 'in_progress', notes: 'Started.' };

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
        filters: { id: ID, company_id: COMPANY_ID },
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

  it('answers Not found when no row was affected', async () => {
    supabase.respond('jobs.update', { data: [] });

    expect(await save({})).toEqual(NOT_FOUND);
    expect(revalidatePath).not.toHaveBeenCalled();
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
  const currently = (status: string) => supabase.respond('jobs.select', { data: { status } });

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
        filters: { id: ID, company_id: COMPANY_ID, status: from },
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

  it('answers Not found when no row was affected', async () => {
    currently('assigned');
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
