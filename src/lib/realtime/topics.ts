import { z } from 'zod';
import { Constants, type Database } from '@/lib/database.types';

/** The event the database sends on a company's job channel. */
export const JOB_CHANGED_EVENT = 'job_changed';

/** The private channel of a company's jobs, as the database trigger names it. */
export function jobsTopic(companyId: string): string {
  return `company:${companyId}:jobs`;
}

export type JobChange = {
  jobId: string;
  op: 'INSERT' | 'UPDATE' | 'DELETE';
  status: Database['public']['Enums']['job_status'] | null;
};

// One schema per field and no z.object(): it runs in the browser, where zod's object parser
// probes for eval, which the Content-Security-Policy reports as a violation.
const jobId = z.uuid();
const op = z.enum(['INSERT', 'UPDATE', 'DELETE']);
const status = z.enum(Constants.public.Enums.job_status).nullable();

/** Null unless it is a job change. Other keys, such as the message `id`, are ignored. */
export function parseJobChange(payload: unknown): JobChange | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const fields: Partial<Record<'job_id' | 'op' | 'status', unknown>> = payload;
  const parsed = {
    jobId: jobId.safeParse(fields.job_id),
    op: op.safeParse(fields.op),
    status: status.safeParse(fields.status),
  };
  if (!parsed.jobId.success || !parsed.op.success || !parsed.status.success) return null;
  return { jobId: parsed.jobId.data, op: parsed.op.data, status: parsed.status.data };
}
