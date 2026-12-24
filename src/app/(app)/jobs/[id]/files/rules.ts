import { can } from '@/lib/auth/permissions';
import type { Role } from '@/lib/auth/session';
import type { Database } from '@/lib/database.types';

/**
 * Mirrors the delete policy of job_files, which is what enforces it. `stored` is false for a
 * row whose upload did not finish.
 */
export function mayDeleteFile(
  caller: { role: Role; userId: string },
  uploadedBy: string,
  jobStatus: Database['public']['Enums']['job_status'],
  stored = true,
): boolean {
  if (can(caller.role, 'file:delete')) return true;
  return uploadedBy === caller.userId && (!stored || jobStatus !== 'done');
}
