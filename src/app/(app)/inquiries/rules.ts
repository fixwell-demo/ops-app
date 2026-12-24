import type { Database } from '@/lib/database.types';

type Status = Database['public']['Enums']['inquiry_status'];

/** The same rule as `public.create_job_from_inquiry`, which enforces it. */
export const canBecomeJob = (status: Status): boolean => status === 'new' || status === 'in_review';

export const showsJobs = (status: Status): boolean => status !== 'closed';
