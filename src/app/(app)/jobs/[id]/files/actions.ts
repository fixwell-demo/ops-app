'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { z } from 'zod';
import type { ActionResult } from '@/lib/action-result';
import { clientAddress } from '@/lib/client-address';
import { cleanFileName, downloadName, shownName } from '@/lib/files/names';
import { sniffType } from '@/lib/files/sniff';
import { FILE_BUCKET, FILE_TYPES, MAX_FILE_BYTES, TOO_LARGE } from '@/lib/files/types';
import {
  authorize,
  FAILED,
  failed,
  invalid,
  NOT_ALLOWED,
  NOT_FOUND,
  parseForm,
} from '@/lib/server-action';
import { createClient } from '@/lib/supabase/server';
import { createFileLimit, fileLimitScale } from './limits';
import { fileIdSchema, uploadSchema } from './schemas';

// Every call uses the caller's session, so the policies of the table and the bucket decide.
// Neither file names nor signed links are ever logged.

const LINK_SECONDS = 60;

const refuse = (error: string) => ({ ok: false as const, error });
const LINK_FAILED = refuse('Something went wrong. Please try again.');

const perMinute = (limit: number) => createFileLimit(limit * fileLimitScale());
const limits = { upload: perMinute(10), link: perMinute(60), remove: perMinute(30) };
const TOO_MANY = refuse('Too many requests. Try again in a minute.');

/** Counts the call, so it is asked once, before anything is read or stored. */
const overLimit = async (limit: (typeof limits)['upload'], userId: string) =>
  !limit(userId, clientAddress(await headers()));

/** Refusals of the database that the caller can be told about. */
const ROW_REFUSALS: Record<string, ActionResult> = {
  P0004: refuse('A job can have up to 10 files.'),
  P0006: refuse(
    'This company has reached its file limit. Files are cleared with the nightly reset.',
  ),
  P0007: refuse('You have unfinished uploads. Remove them or wait a moment, then try again.'),
  '42501': NOT_ALLOWED,
};

export async function uploadJobFile(
  _previous: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const input = uploadSchema.safeParse({
    jobId: formData.get('jobId'),
    file: formData.getAll('file'),
  });
  if (!input.success) return invalid(z.flattenError(input.error).fieldErrors);
  const session = await authorize('file:attach');
  if (!session) return NOT_ALLOWED;
  if (await overLimit(limits.upload, session.userId)) return TOO_MANY;

  const { jobId, file } = input.data;
  const supabase = await createClient({ canPersist: true });
  const job = await supabase
    .from('jobs')
    .select('company_id, status')
    .eq('id', jobId)
    .eq('company_id', session.companyId)
    .maybeSingle();
  if (job.error) return failed('Reading a job', job.error);
  if (!job.data) return NOT_FOUND;
  if (job.data.status === 'cancelled') return refuse('Files cannot be added to a cancelled job.');

  // The size is known without reading; the type is decided by the bytes alone.
  if (file.size === 0) return refuse('This file is empty.');
  if (file.size > MAX_FILE_BYTES) return refuse(TOO_LARGE);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = sniffType(bytes);
  if (!type) return refuse('Only JPEG, PNG, WebP and PDF files can be attached.');

  const id = randomUUID();
  const path = `${job.data.company_id}/${jobId}/${id}.${FILE_TYPES[type].extension}`;
  // The row first: the bucket takes an object only at the path of the caller's own row.
  const added = await supabase.from('job_files').insert({
    id,
    company_id: job.data.company_id,
    job_id: jobId,
    object_path: path,
    // The ending of the type, whatever the file was called.
    original_name: downloadName(cleanFileName(file.name), type),
    content_type: type,
    size_bytes: bytes.length,
    uploaded_by: session.userId,
  });
  if (added.error) {
    return ROW_REFUSALS[added.error.code] ?? failed('Adding a file', added.error);
  }

  const uploaded = await supabase.storage
    .from(FILE_BUCKET)
    .upload(path, bytes, { contentType: type, upsert: false, cacheControl: '60' });
  if (uploaded.error) {
    const removed = await supabase
      .from('job_files')
      .delete()
      .eq('id', id)
      .eq('company_id', session.companyId)
      .select('id');
    // A row that stayed is listed, and can be deleted from the list.
    if (removed.error || !removed.data?.length) {
      failed('Removing the row of a failed upload', removed.error);
      revalidatePath(`/jobs/${jobId}`);
    }
    return failed('Uploading a file', { code: uploaded.error.statusCode });
  }

  revalidatePath(`/jobs/${jobId}`);
  return { ok: true };
}

export type FileLink = { ok: true; url: string } | { ok: false; error: string };

export async function getJobFileUrl(_previous: unknown, formData: FormData): Promise<FileLink> {
  const input = parseForm(fileIdSchema, formData);
  if ('failure' in input) return { ok: false, error: 'Not found.' };
  const session = await authorize('file:read');
  if (!session) return { ok: false, error: 'Not allowed.' };
  if (await overLimit(limits.link, session.userId)) return TOO_MANY;

  const supabase = await createClient({ canPersist: true });
  // Only a file the caller may see has a row here, and the path comes from that row.
  const file = await supabase
    .from('job_files')
    .select('object_path, original_name, content_type')
    .eq('id', input.data.id)
    .eq('company_id', session.companyId)
    .maybeSingle();
  if (file.error) {
    failed('Reading a file', file.error);
    return LINK_FAILED;
  }
  if (!file.data) return { ok: false, error: 'Not found.' };

  const signed = await supabase.storage
    .from(FILE_BUCKET)
    .createSignedUrl(file.data.object_path, LINK_SECONDS, {
      // Rebuilt here: a row can be written through the API with any name.
      download: shownName(file.data.original_name, file.data.content_type),
    });
  if (signed.error) {
    if (signed.error.statusCode === '404') return { ok: false, error: 'Not found.' };
    failed('Signing a file link', { code: signed.error.statusCode });
    return LINK_FAILED;
  }
  return { ok: true, url: signed.data.signedUrl };
}

export async function deleteJobFile(
  _previous: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const input = parseForm(fileIdSchema, formData);
  if ('failure' in input) return input.failure;
  // Who may delete which file is the row-level rule's to say.
  const session = await authorize('file:read');
  if (!session) return NOT_ALLOWED;
  if (await overLimit(limits.remove, session.userId)) return TOO_MANY;

  const { id } = input.data;
  const supabase = await createClient({ canPersist: true });
  const file = await supabase
    .from('job_files')
    .select('job_id, object_path')
    .eq('id', id)
    .eq('company_id', session.companyId)
    .maybeSingle();
  if (file.error) return failed('Reading a file', file.error);
  if (!file.data) return NOT_FOUND;

  // The object first: a row cannot be deleted while its object is stored. A refused removal
  // is no error, so the row delete is what tells.
  const removed = await supabase.storage.from(FILE_BUCKET).remove([file.data.object_path]);
  if (removed.error) {
    failed('Removing a file', { code: removed.error.statusCode });
    return FAILED;
  }
  const { data, error } = await supabase
    .from('job_files')
    .delete()
    .eq('id', id)
    .eq('company_id', session.companyId)
    .select('id');
  if (error) return failed('Deleting a file', error);
  if (!data?.length) return refuse('This file cannot be deleted.');

  revalidatePath(`/jobs/${file.data.job_id}`);
  return { ok: true };
}
