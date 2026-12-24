import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/ui/page-header';
import { can } from '@/lib/auth/permissions';
import { requireSession } from '@/lib/auth/session';
import { requireSupabaseConfig } from '@/lib/env';
import { formatDateTime } from '@/lib/format';
import { JOB_STATUS_LABELS, SERVICE_TYPE_LABELS } from '@/lib/labels';
import { jobsTopic } from '@/lib/realtime/topics';
import { createClient } from '@/lib/supabase/server';
import { BoardCard } from './board-card';
import { BOARD_STATUSES, recentDoneFilter } from './columns';
import { LiveBoard } from './live-board';

export default async function BoardPage() {
  const { role, companyId } = await requireSession();
  if (!can(role, 'board:read')) notFound();

  const { url, publishableKey } = requireSupabaseConfig();
  const supabase = await createClient();
  const [jobs, team] = await Promise.all([
    supabase
      .from('jobs')
      .select('id, title, service_type, status, scheduled_for, assigned_to')
      .eq('company_id', companyId)
      .in('status', [...BOARD_STATUSES])
      .or(recentDoneFilter())
      .order('scheduled_for', { ascending: true, nullsFirst: false })
      .order('created_at', { ascending: false }),
    supabase.from('memberships').select('user_id, display_name').eq('company_id', companyId),
  ]);
  if (jobs.error) throw new Error(`Listing jobs failed: ${jobs.error.code}`);
  if (team.error) throw new Error(`Reading the team failed: ${team.error.code}`);
  const names = new Map(team.data.map((member) => [member.user_id, member.display_name]));

  return (
    // data-wide: the root layout gives the four columns more room.
    <div data-wide>
      <PageHeader title="Board" description="Jobs by status. Done shows the last 7 days." />
      <LiveBoard topic={jobsTopic(companyId)} supabaseUrl={url} publishableKey={publishableKey}>
        <div className="grid gap-3 lg:grid-cols-4 lg:items-start">
          {BOARD_STATUSES.map((status) => {
            const cards = jobs.data.filter((job) => job.status === status);
            return (
              <details
                key={status}
                open
                data-testid="board-column"
                data-status={status}
                className="min-w-0 rounded-lg border border-slate-200 bg-slate-100"
              >
                <summary className="min-h-11 cursor-pointer px-3 py-2.5 font-semibold">
                  <h2 className="inline">
                    {JOB_STATUS_LABELS[status]} ({cards.length})
                  </h2>
                </summary>
                {cards.length === 0 ? (
                  <p className="px-3 pb-3 text-sm text-slate-600">No jobs.</p>
                ) : (
                  <ul className="space-y-2 px-2 pb-2">
                    {cards.map((job) => (
                      <BoardCard key={job.id} id={job.id}>
                        {/* The link covers the whole card. */}
                        <Link
                          href={`/jobs/${job.id}`}
                          className="font-semibold break-words text-accent after:absolute after:inset-0"
                        >
                          {job.title}
                        </Link>
                        <p className="mt-1">{SERVICE_TYPE_LABELS[job.service_type]}</p>
                        <p className="break-words">
                          {(job.assigned_to && names.get(job.assigned_to)) || 'Unassigned'}
                        </p>
                        <p className="text-slate-600">
                          {job.scheduled_for ? formatDateTime(job.scheduled_for) : 'Not scheduled'}
                        </p>
                      </BoardCard>
                    ))}
                  </ul>
                )}
              </details>
            );
          })}
        </div>
      </LiveBoard>
    </div>
  );
}
