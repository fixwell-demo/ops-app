'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { ActionResult } from '@/lib/action-result';
import {
  authorize,
  changed,
  failed,
  invalid,
  NOT_ALLOWED,
  NOT_FOUND,
  nothingUpdated,
  parseForm,
} from '@/lib/server-action';
import { createClient } from '@/lib/supabase/server';
import { nextProgressStep, statusForAssignee } from './rules';
import { deleteJobSchema, progressSchema, updateJobSchema } from './schemas';

const BAD_STEP: ActionResult = { ok: false, error: 'That change is not allowed.' };

function revalidateJob(id: string): void {
  revalidatePath('/jobs');
  revalidatePath(`/jobs/${id}`);
}

export async function updateJob(
  _previous: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const input = parseForm(updateJobSchema, formData);
  if ('failure' in input) return input.failure;
  const session = await authorize('job:write');
  if (!session) return NOT_ALLOWED;

  const { id, title, serviceType, address, scheduledFor, assignedTo, status, updatedAt } =
    input.data;
  const supabase = await createClient({ canPersist: true });

  if (assignedTo) {
    const technician = await supabase
      .from('memberships')
      .select('user_id')
      .eq('company_id', session.companyId)
      .eq('user_id', assignedTo)
      .eq('role', 'technician')
      .maybeSingle();
    if (technician.error) return failed('Reading a technician', technician.error);
    if (!technician.data) {
      return invalid({ assignedTo: ['Choose a technician from the list.'] });
    }
  }

  const { data, error } = await supabase
    .from('jobs')
    .update({
      title,
      service_type: serviceType,
      address,
      scheduled_for: scheduledFor,
      assigned_to: assignedTo,
      status: statusForAssignee(status, assignedTo),
    })
    .eq('id', id)
    .eq('company_id', session.companyId)
    // Every field is written, so a form from before someone else's write would undo it.
    .eq('updated_at', updatedAt)
    .select('id');
  if (error) return failed('Updating a job', error);
  if (!data?.length) {
    return nothingUpdated(supabase, 'jobs', {
      id,
      companyId: session.companyId,
      version: updatedAt,
    });
  }

  revalidateJob(id);
  return { ok: true };
}

export async function deleteJob(
  _previous: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const input = parseForm(deleteJobSchema, formData);
  if ('failure' in input) return input.failure;
  const session = await authorize('job:delete');
  if (!session) return NOT_ALLOWED;

  const supabase = await createClient({ canPersist: true });
  const { data, error } = await supabase
    .from('jobs')
    .delete()
    .eq('id', input.data.id)
    .eq('company_id', session.companyId)
    .select('id');
  // A deposit is the record of money, so its job stays.
  if (error?.code === '23503' && error.message === 'job has a deposit') {
    return { ok: false, error: 'This job has a deposit and is kept as a record.' };
  }
  // The database keeps a job while it has files: their objects would be left behind.
  if (error?.code === '23503' && error.message === 'job has files') {
    return { ok: false, error: "Remove this job's files first." };
  }
  if (error) return failed('Deleting a job', error);
  if (!data?.length) return NOT_FOUND;

  revalidateJob(input.data.id);
  redirect('/jobs');
}

export async function updateJobProgress(
  _previous: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const input = parseForm(progressSchema, formData);
  if ('failure' in input) return input.failure;
  const session = await authorize('job:progress');
  if (!session) return NOT_ALLOWED;

  const { id, status, notes, updatedAt } = input.data;
  const supabase = await createClient({ canPersist: true });
  // Row-level security hides other people's jobs from a technician.
  const job = await supabase
    .from('jobs')
    .select('status, updated_at')
    .eq('id', id)
    .eq('company_id', session.companyId)
    .maybeSingle();
  if (job.error) return failed('Reading a job', job.error);
  if (!job.data) return NOT_FOUND;
  // Before the step check: what a stale page asks for may no longer be a step at all.
  if (job.data.updated_at !== updatedAt) return changed('jobs');
  if (nextProgressStep(job.data.status)?.status !== status) return BAD_STEP;

  const { data, error } = await supabase
    .from('jobs')
    .update({ status, notes })
    .eq('id', id)
    .eq('company_id', session.companyId)
    .eq('status', job.data.status)
    .eq('updated_at', updatedAt)
    .select('id');
  if (error) {
    const answer = failed('Updating job progress', error);
    return error.code === '42501' ? BAD_STEP : answer;
  }
  if (!data?.length) {
    return nothingUpdated(supabase, 'jobs', {
      id,
      companyId: session.companyId,
      version: updatedAt,
    });
  }

  revalidateJob(id);
  return { ok: true };
}
