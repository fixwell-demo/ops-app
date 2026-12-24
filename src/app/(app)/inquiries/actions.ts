'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { ActionResult } from '@/lib/action-result';
import {
  AT_DEMO_LIMIT,
  authorize,
  DEMO_LIMIT,
  failed,
  invalid,
  NOT_ALLOWED,
  NOT_FOUND,
  nothingUpdated,
  parseForm,
} from '@/lib/server-action';
import { createClient } from '@/lib/supabase/server';
import {
  createInquirySchema,
  createJobSchema,
  deleteInquirySchema,
  updateStatusSchema,
} from './schemas';

const NOT_CONVERTIBLE: ActionResult = {
  ok: false,
  error: 'This inquiry is already converted or closed.',
};

/**
 * `create_job_from_inquiry` reports its status rule and the length checks of the jobs table
 * with the same code; only the message tells them apart.
 */
function refusedJob(message: string): ActionResult | null {
  if (message === 'inquiry is already converted or closed') return NOT_CONVERTIBLE;
  if (message.includes('"jobs_title_check"')) {
    return invalid({ title: ['Use at most 200 characters.'] });
  }
  if (message.includes('"jobs_address_check"')) {
    return invalid({ address: ['Use at most 500 characters.'] });
  }
  return null;
}

/** Why a delete matched no row: the inquiry is gone, or it is kept for its decided reply. */
async function notDeleted(
  supabase: Awaited<ReturnType<typeof createClient>>,
  id: string,
  companyId: string,
): Promise<ActionResult> {
  const [inquiry, decided] = await Promise.all([
    supabase.from('inquiries').select('id').eq('id', id).eq('company_id', companyId).maybeSingle(),
    supabase
      .from('reply_drafts')
      .select('id')
      .eq('inquiry_id', id)
      .eq('company_id', companyId)
      .neq('status', 'pending')
      .limit(1)
      .maybeSingle(),
  ]);
  const error = inquiry.error ?? decided.error;
  if (error) return failed('Reading an inquiry that was not deleted', error);
  if (!inquiry.data || !decided.data) return NOT_FOUND;
  return { ok: false, error: 'This inquiry has a decided reply and cannot be deleted.' };
}

function revalidateInquiry(id: string): void {
  revalidatePath('/inquiries');
  revalidatePath(`/inquiries/${id}`);
}

export async function createInquiry(
  _previous: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const input = parseForm(createInquirySchema, formData);
  if ('failure' in input) return input.failure;
  const session = await authorize('inquiry:write');
  if (!session) return NOT_ALLOWED;

  const supabase = await createClient({ canPersist: true });
  const { data, error } = await supabase
    .from('inquiries')
    .insert({
      company_id: session.companyId,
      customer_name: input.data.customerName,
      customer_email: input.data.customerEmail,
      customer_phone: input.data.customerPhone,
      service_type: input.data.serviceType,
      source: input.data.source,
      message: input.data.message,
    })
    .select('id')
    .single();
  if (error?.code === DEMO_LIMIT) return AT_DEMO_LIMIT;
  if (error || !data) return failed('Creating an inquiry', error);

  revalidateInquiry(data.id);
  redirect(`/inquiries/${data.id}`);
}

export async function updateInquiryStatus(
  _previous: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const input = parseForm(updateStatusSchema, formData);
  if ('failure' in input) return input.failure;
  const session = await authorize('inquiry:write');
  if (!session) return NOT_ALLOWED;

  const supabase = await createClient({ canPersist: true });
  const { data, error } = await supabase
    .from('inquiries')
    .update({ status: input.data.status })
    .eq('id', input.data.id)
    .eq('company_id', session.companyId)
    .eq('updated_at', input.data.updatedAt)
    .select('id');
  if (error) return failed('Changing an inquiry status', error);
  if (!data?.length) {
    return nothingUpdated(supabase, 'inquiries', {
      id: input.data.id,
      companyId: session.companyId,
      version: input.data.updatedAt,
    });
  }

  revalidateInquiry(input.data.id);
  return { ok: true };
}

export async function deleteInquiry(
  _previous: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const input = parseForm(deleteInquirySchema, formData);
  if ('failure' in input) return input.failure;
  const session = await authorize('inquiry:delete');
  if (!session) return NOT_ALLOWED;

  const supabase = await createClient({ canPersist: true });
  const { data, error } = await supabase
    .from('inquiries')
    .delete()
    .eq('id', input.data.id)
    .eq('company_id', session.companyId)
    .select('id');
  if (error) return failed('Deleting an inquiry', error);
  if (!data?.length) return notDeleted(supabase, input.data.id, session.companyId);

  revalidateInquiry(input.data.id);
  // Its jobs stay, without the link.
  revalidatePath('/jobs');
  redirect('/inquiries');
}

export async function createJobFromInquiry(
  _previous: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const input = parseForm(createJobSchema, formData);
  if ('failure' in input) return input.failure;
  const session = await authorize('job:write');
  if (!session) return NOT_ALLOWED;

  const { inquiryId, title, address } = input.data;
  const supabase = await createClient({ canPersist: true });
  // Row-level security decides what the function may touch; this holds it to the company of
  // the session as well.
  const inquiry = await supabase
    .from('inquiries')
    .select('id')
    .eq('id', inquiryId)
    .eq('company_id', session.companyId)
    .maybeSingle();
  if (inquiry.error) return failed('Reading an inquiry', inquiry.error);
  if (!inquiry.data) return NOT_FOUND;

  const { data, error } = await supabase.rpc('create_job_from_inquiry', {
    p_inquiry_id: inquiryId,
    p_title: title,
    p_address: address,
  });
  if (error) {
    if (error.code === DEMO_LIMIT) return AT_DEMO_LIMIT;
    const refused = error.code === '23514' ? refusedJob(error.message) : null;
    return refused ?? failed('Creating a job', error);
  }
  // The generated type says string; the function returns null for an inquiry it cannot see.
  const jobId = data as string | null;
  if (jobId === null) return NOT_FOUND;

  revalidateInquiry(inquiryId);
  revalidatePath('/jobs');
  redirect(`/jobs/${jobId}`);
}
