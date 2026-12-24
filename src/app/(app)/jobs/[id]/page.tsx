import { notFound } from 'next/navigation';
import { BackLink } from '@/components/ui/back-link';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { ConfirmDelete } from '@/components/ui/confirm-delete';
import { DetailList } from '@/components/ui/detail-list';
import { PageHeader } from '@/components/ui/page-header';
import { can } from '@/lib/auth/permissions';
import { requireSession } from '@/lib/auth/session';
import { formatDateTime, toDateTimeInput } from '@/lib/format';
import { SERVICE_TYPE_LABELS } from '@/lib/labels';
import { createClient } from '@/lib/supabase/server';
import { deleteJob } from '../actions';
import { EditJobForm } from '../edit-job-form';
import { ProgressForm } from '../progress-form';
import { jobIdSchema } from '../schemas';

export default async function JobPage({ params }: { params: Promise<{ id: string }> }) {
  const { role, companyId } = await requireSession();
  if (!can(role, 'job:read')) notFound();
  const id = jobIdSchema.safeParse((await params).id);
  if (!id.success) notFound();

  const supabase = await createClient();
  const [job, team] = await Promise.all([
    supabase.from('jobs').select('*').eq('id', id.data).eq('company_id', companyId).maybeSingle(),
    supabase
      .from('memberships')
      .select('user_id, display_name, role')
      .eq('company_id', companyId)
      .order('display_name', { ascending: true }),
  ]);
  if (job.error) throw new Error(`Reading a job failed: ${job.error.code}`);
  if (team.error) throw new Error(`Reading the team failed: ${team.error.code}`);
  // Another technician's job is not returned at all.
  if (!job.data) notFound();
  const row = job.data;
  const office = can(role, 'job:write');
  const assignee = team.data.find((member) => member.user_id === row.assigned_to);

  return (
    <>
      <BackLink href="/jobs" label={office ? 'All jobs' : 'My jobs'} />
      <PageHeader title={row.title} actions={<Badge status={row.status} />} />
      <div className="space-y-4">
        <Card>
          <DetailList
            items={[
              ['Service', SERVICE_TYPE_LABELS[row.service_type]],
              ['Address', row.address],
              [
                'Scheduled',
                row.scheduled_for ? formatDateTime(row.scheduled_for) : 'Not scheduled',
              ],
              ['Assignee', assignee?.display_name ?? 'Unassigned'],
              ['Notes', row.notes || 'No notes yet.'],
            ]}
          />
          {row.inquiry_id && can(role, 'inquiry:read') && (
            <div className="mt-3">
              <BackLink href={`/inquiries/${row.inquiry_id}`} label="View the source inquiry" />
            </div>
          )}
        </Card>
        {office && (
          <Card>
            <h2 className="text-lg font-semibold">Edit job</h2>
            <EditJobForm
              job={row}
              scheduledFor={row.scheduled_for ? toDateTimeInput(row.scheduled_for) : ''}
              technicians={team.data.filter((member) => member.role === 'technician')}
            />
          </Card>
        )}
        {!office && can(role, 'job:progress') && <ProgressForm job={row} />}
        {can(role, 'job:delete') && (
          <ConfirmDelete
            action={deleteJob}
            id={row.id}
            label="Delete job"
            warning="The job is removed for good."
          />
        )}
      </div>
    </>
  );
}
