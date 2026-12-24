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
import { readJobDeposits } from './deposit/database';
import { DepositPanel } from './deposit/panel';
import { EditJobForm } from '../edit-job-form';
import { Attachments } from './files/attachments';
import { unfinishedIds } from './files/stored';
import { ProgressForm } from '../progress-form';
import { jobIdSchema } from '../schemas';

export default async function JobPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ deposit?: string | string[] }>;
}) {
  const session = await requireSession();
  const { role, companyId } = session;
  if (!can(role, 'job:read')) notFound();
  const id = jobIdSchema.safeParse((await params).id);
  if (!id.success) notFound();

  const supabase = await createClient();
  const showFiles = can(role, 'file:read');
  const showDeposits = can(role, 'deposit:read');
  const [job, team, files, deposits, subcontractors] = await Promise.all([
    supabase.from('jobs').select('*').eq('id', id.data).eq('company_id', companyId).maybeSingle(),
    supabase
      .from('memberships')
      .select('user_id, display_name, role')
      .eq('company_id', companyId)
      .order('display_name', { ascending: true }),
    showFiles
      ? supabase
          .from('job_files')
          .select(
            'id, object_path, original_name, content_type, size_bytes, uploaded_by, created_at',
          )
          .eq('job_id', id.data)
          .eq('company_id', companyId)
          .order('created_at', { ascending: true })
          .order('id', { ascending: true })
      : null,
    showDeposits ? readJobDeposits(supabase, companyId, id.data) : null,
    showDeposits
      ? supabase
          .from('subcontractors')
          .select('id, name, stripe_account_id')
          .eq('company_id', companyId)
          .order('name', { ascending: true })
      : null,
  ]);
  if (job.error) throw new Error(`Reading a job failed: ${job.error.code}`);
  if (team.error) throw new Error(`Reading the team failed: ${team.error.code}`);
  if (files?.error) throw new Error(`Reading the files failed: ${files.error.code}`);
  if (deposits?.error) throw new Error(`Reading the deposits failed: ${deposits.error.code}`);
  if (subcontractors?.error) {
    throw new Error(`Reading the subcontractors failed: ${subcontractors.error.code}`);
  }
  // Another technician's job is not returned at all.
  if (!job.data) notFound();
  const row = job.data;
  const office = can(role, 'job:write');
  const unfinished = await unfinishedIds(supabase, companyId, row.id, files?.data ?? []);
  const assignee = team.data.find((member) => member.user_id === row.assigned_to);
  const outcome = (await searchParams).deposit;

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
        {files && (
          <Attachments
            job={row}
            files={files.data}
            unfinished={unfinished}
            team={team.data}
            session={session}
          />
        )}
        {deposits && (
          <DepositPanel
            job={row}
            deposits={deposits.data ?? []}
            subcontractors={subcontractors?.data ?? []}
            canManage={can(role, 'deposit:manage')}
            outcome={typeof outcome === 'string' ? outcome : undefined}
          />
        )}
        {can(role, 'job:delete') &&
          (deposits?.data?.length ? (
            <p className="text-sm text-slate-700">
              This job has a deposit and is kept as a record.
            </p>
          ) : files?.data.length ? (
            <p className="text-sm text-slate-700">
              Remove this job&apos;s files before deleting it.
            </p>
          ) : (
            <ConfirmDelete
              action={deleteJob}
              id={row.id}
              label="Delete job"
              warning="The job is removed for good."
            />
          ))}
      </div>
    </>
  );
}
