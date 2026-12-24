import { notFound } from 'next/navigation';
import { Badge } from '@/components/ui/badge';
import { PageHeader } from '@/components/ui/page-header';
import { RecordList } from '@/components/ui/record-list';
import { StatusFilter } from '@/components/ui/status-filter';
import { can } from '@/lib/auth/permissions';
import { requireSession } from '@/lib/auth/session';
import { formatDateTime } from '@/lib/format';
import { JOB_STATUS_LABELS, SERVICE_TYPE_LABELS } from '@/lib/labels';
import { createClient } from '@/lib/supabase/server';
import { statusFilterSchema } from './schemas';

export default async function JobsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[] }>;
}) {
  const { role, companyId } = await requireSession();
  if (!can(role, 'job:read')) notFound();
  const status = statusFilterSchema.parse((await searchParams).status);

  const supabase = await createClient();
  // Which of the company's jobs a technician gets is decided by row-level security.
  let query = supabase
    .from('jobs')
    .select('id, title, service_type, status, scheduled_for, assigned_to')
    .eq('company_id', companyId)
    .order('scheduled_for', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: false });
  if (status) query = query.eq('status', status);
  const [jobs, team] = await Promise.all([
    query,
    supabase.from('memberships').select('user_id, display_name').eq('company_id', companyId),
  ]);
  if (jobs.error) throw new Error(`Listing jobs failed: ${jobs.error.code}`);
  if (team.error) throw new Error(`Reading the team failed: ${team.error.code}`);
  const names = new Map(team.data.map((member) => [member.user_id, member.display_name]));

  return (
    <>
      <PageHeader title={role === 'technician' ? 'My jobs' : 'Jobs'} />
      <StatusFilter path="/jobs" labels={JOB_STATUS_LABELS} current={status} />
      <RecordList
        columns={['Job', 'Service', 'Status', 'Scheduled', 'Assignee']}
        empty={status ? `No jobs with the status “${JOB_STATUS_LABELS[status]}”.` : 'No jobs yet.'}
        rows={jobs.data.map((job) => ({
          id: job.id,
          href: `/jobs/${job.id}`,
          title: job.title,
          cells: [
            SERVICE_TYPE_LABELS[job.service_type],
            <Badge key="status" status={job.status} />,
            job.scheduled_for ? formatDateTime(job.scheduled_for) : 'Not scheduled',
            (job.assigned_to && names.get(job.assigned_to)) || 'Unassigned',
          ],
        }))}
      />
    </>
  );
}
