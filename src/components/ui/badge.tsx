import type { Database } from '@/lib/database.types';

type Enums = Database['public']['Enums'];
type Status = Enums['inquiry_status'] | Enums['job_status'];

const STATUSES: Record<Status, { label: string; colours: string }> = {
  new: { label: 'New', colours: 'bg-sky-100 text-sky-900' },
  in_review: { label: 'In review', colours: 'bg-amber-100 text-amber-900' },
  converted: { label: 'Converted', colours: 'bg-emerald-100 text-emerald-900' },
  closed: { label: 'Closed', colours: 'bg-slate-200 text-slate-800' },
  scheduled: { label: 'Scheduled', colours: 'bg-sky-100 text-sky-900' },
  assigned: { label: 'Assigned', colours: 'bg-violet-100 text-violet-900' },
  in_progress: { label: 'In progress', colours: 'bg-amber-100 text-amber-900' },
  done: { label: 'Done', colours: 'bg-emerald-100 text-emerald-900' },
  cancelled: { label: 'Cancelled', colours: 'bg-slate-200 text-slate-800' },
};

export function Badge({ status }: { status: Status }) {
  const { label, colours } = STATUSES[status];

  return (
    <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${colours}`}>
      {label}
    </span>
  );
}
