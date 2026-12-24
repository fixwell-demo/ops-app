import type { Database } from '@/lib/database.types';

type JobStatus = Database['public']['Enums']['job_status'];

/** Keeps the status in step with the assignee when the office edits a job. */
export function statusForAssignee(status: JobStatus, assignedTo: string | null): JobStatus {
  if (assignedTo && status === 'scheduled') return 'assigned';
  if (!assignedTo && status === 'assigned') return 'scheduled';
  return status;
}

/** The one step a job can be moved forward from here; the database enforces the same. */
export function nextProgressStep(
  status: JobStatus,
): { status: 'in_progress' | 'done'; label: string } | null {
  if (status === 'assigned') return { status: 'in_progress', label: 'Start job' };
  if (status === 'in_progress') return { status: 'done', label: 'Mark done' };
  return null;
}
