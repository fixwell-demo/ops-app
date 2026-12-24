import type { Database } from '@/lib/database.types';

type Status = Database['public']['Enums']['job_status'];

/** The columns of the board, in order. Cancelled jobs are not on it. */
export const BOARD_STATUSES = [
  'scheduled',
  'assigned',
  'in_progress',
  'done',
] as const satisfies readonly Status[];

const DONE_SHOWN_FOR_MS = 7 * 24 * 60 * 60 * 1000;

/** The PostgREST `or` filter that keeps only the recently updated among the done jobs. */
export function recentDoneFilter(now = Date.now()): string {
  return `status.neq.done,updated_at.gte.${new Date(now - DONE_SHOWN_FOR_MS).toISOString()}`;
}
