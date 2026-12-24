'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { ActionResult } from '@/lib/action-result';
import {
  authorize,
  failed,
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

  const supabase = await createClient();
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

  const supabase = await createClient();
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

  const supabase = await createClient();
  const { data, error } = await supabase
    .from('inquiries')
    .delete()
    .eq('id', input.data.id)
    .eq('company_id', session.companyId)
    .select('id');
  if (error) return failed('Deleting an inquiry', error);
  if (!data?.length) return NOT_FOUND;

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
  const supabase = await createClient();
  const inquiry = await supabase
    .from('inquiries')
    .select('id, service_type')
    .eq('id', inquiryId)
    .eq('company_id', session.companyId)
    .maybeSingle();
  if (inquiry.error) return failed('Reading an inquiry', inquiry.error);
  if (!inquiry.data) return NOT_FOUND;

  const job = await supabase
    .from('jobs')
    .insert({
      company_id: session.companyId,
      inquiry_id: inquiryId,
      service_type: inquiry.data.service_type,
      title,
      address,
    })
    .select('id')
    .single();
  if (job.error || !job.data) return failed('Creating a job', job.error);

  const converted = await supabase
    .from('inquiries')
    .update({ status: 'converted' })
    .eq('id', inquiryId)
    .eq('company_id', session.companyId)
    .select('id');
  // The job exists by now, so an error answer would only invite a second one.
  if (converted.error || !converted.data?.length) {
    failed('Marking an inquiry as converted', converted.error);
  }

  revalidateInquiry(inquiryId);
  revalidatePath('/jobs');
  redirect(`/jobs/${job.data.id}`);
}
