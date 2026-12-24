import type { Database } from '@/lib/database.types';
import { DRAFT_STATUS_LABELS, INQUIRY_STATUS_LABELS, JOB_STATUS_LABELS } from '@/lib/labels';

type Enums = Database['public']['Enums'];
type Status = Enums['inquiry_status'] | Enums['job_status'] | Enums['draft_status'];

const LABELS: Record<Status, string> = {
  ...INQUIRY_STATUS_LABELS,
  ...JOB_STATUS_LABELS,
  ...DRAFT_STATUS_LABELS,
};

const COLOURS: Record<Status, string> = {
  new: 'bg-sky-100 text-sky-900',
  in_review: 'bg-amber-100 text-amber-900',
  converted: 'bg-emerald-100 text-emerald-900',
  closed: 'bg-slate-200 text-slate-800',
  scheduled: 'bg-sky-100 text-sky-900',
  assigned: 'bg-violet-100 text-violet-900',
  in_progress: 'bg-amber-100 text-amber-900',
  done: 'bg-emerald-100 text-emerald-900',
  cancelled: 'bg-slate-200 text-slate-800',
  pending: 'bg-amber-100 text-amber-900',
  approved: 'bg-emerald-100 text-emerald-900',
  rejected: 'bg-red-100 text-red-900',
};

export function Badge({ status }: { status: Status }) {
  return (
    <span
      className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap ${COLOURS[status]}`}
    >
      {LABELS[status]}
    </span>
  );
}
