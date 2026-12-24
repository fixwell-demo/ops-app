import Link from 'next/link';
import { notFound } from 'next/navigation';
import { BackLink } from '@/components/ui/back-link';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { ConfirmDelete } from '@/components/ui/confirm-delete';
import { DetailList } from '@/components/ui/detail-list';
import { PageHeader } from '@/components/ui/page-header';
import { can } from '@/lib/auth/permissions';
import { requireSession } from '@/lib/auth/session';
import { formatDateTime } from '@/lib/format';
import { DRAFT_ORIGIN_LABELS, INQUIRY_SOURCE_LABELS, SERVICE_TYPE_LABELS } from '@/lib/labels';
import { createClient } from '@/lib/supabase/server';
import { deleteInquiry } from '../actions';
import { CreateJobForm } from '../create-job-form';
import { canBecomeJob, showsJobs } from '../rules';
import { inquiryIdSchema } from '../schemas';
import { StatusForm } from '../status-form';

export default async function InquiryPage({ params }: { params: Promise<{ id: string }> }) {
  const { role, companyId } = await requireSession();
  if (!can(role, 'inquiry:read')) notFound();
  const id = inquiryIdSchema.safeParse((await params).id);
  if (!id.success) notFound();

  const supabase = await createClient();
  const [inquiry, jobs, drafts] = await Promise.all([
    supabase
      .from('inquiries')
      .select('*')
      .eq('id', id.data)
      .eq('company_id', companyId)
      .maybeSingle(),
    supabase
      .from('jobs')
      .select('id, title, status')
      .eq('inquiry_id', id.data)
      .eq('company_id', companyId)
      .order('created_at', { ascending: true }),
    can(role, 'draft:read')
      ? supabase
          .from('reply_drafts')
          .select('id, origin, status, created_at')
          .eq('inquiry_id', id.data)
          .eq('company_id', companyId)
          .order('created_at', { ascending: true })
      : null,
  ]);
  if (inquiry.error) throw new Error(`Reading an inquiry failed: ${inquiry.error.code}`);
  if (jobs.error) throw new Error(`Reading its jobs failed: ${jobs.error.code}`);
  if (drafts?.error) throw new Error(`Reading its drafts failed: ${drafts.error.code}`);
  if (!inquiry.data) notFound();
  const row = inquiry.data;
  const replies = drafts?.data ?? [];
  // The database keeps an inquiry whose reply was approved or rejected.
  const kept = replies.some((draft) => draft.status !== 'pending');

  return (
    <>
      <BackLink href="/inquiries" label="All inquiries" />
      <PageHeader title={row.customer_name} actions={<Badge status={row.status} />} />
      <div className="space-y-4">
        <Card>
          <DetailList
            items={[
              ['Service', SERVICE_TYPE_LABELS[row.service_type]],
              ['Source', INQUIRY_SOURCE_LABELS[row.source]],
              ['Email', row.customer_email ?? 'Not given'],
              ['Phone', row.customer_phone ?? 'Not given'],
              ['Received', formatDateTime(row.created_at)],
              ['Message', row.message],
            ]}
          />
        </Card>
        {can(role, 'inquiry:write') && (
          <Card>
            <StatusForm id={row.id} status={row.status} version={row.updated_at} />
          </Card>
        )}
        {replies.length > 0 && (
          <Card>
            <h2 className="text-lg font-semibold">Reply</h2>
            <ul className="mt-2 divide-y divide-slate-200">
              {replies.map((draft) => (
                <li
                  key={draft.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-1"
                >
                  <Link
                    href={`/approvals/${draft.id}`}
                    className="flex min-h-11 min-w-0 items-center break-words text-accent underline"
                  >
                    {DRAFT_ORIGIN_LABELS[draft.origin]}, {formatDateTime(draft.created_at)}
                  </Link>
                  <Badge status={draft.status} />
                </li>
              ))}
            </ul>
          </Card>
        )}
        {showsJobs(row.status) && jobs.data.length > 0 && (
          <Card>
            <h2 className="text-lg font-semibold">Jobs from this inquiry</h2>
            <ul className="mt-2 divide-y divide-slate-200">
              {jobs.data.map((job) => (
                <li key={job.id} className="flex flex-wrap items-center justify-between gap-2 py-1">
                  <Link
                    href={`/jobs/${job.id}`}
                    className="flex min-h-11 min-w-0 items-center break-words text-accent underline"
                  >
                    {job.title}
                  </Link>
                  <Badge status={job.status} />
                </li>
              ))}
            </ul>
          </Card>
        )}
        {can(role, 'job:write') && canBecomeJob(row.status) && (
          <Card>
            <h2 className="text-lg font-semibold">Create job</h2>
            <CreateJobForm
              inquiryId={row.id}
              title={`${SERVICE_TYPE_LABELS[row.service_type]} for ${row.customer_name}`.slice(
                0,
                200,
              )}
            />
          </Card>
        )}
        {can(role, 'inquiry:delete') &&
          (kept ? (
            <p className="text-sm text-slate-700">
              This inquiry has a decided reply and is kept as a record.
            </p>
          ) : (
            <ConfirmDelete
              action={deleteInquiry}
              id={row.id}
              label="Delete inquiry"
              warning="The inquiry is removed for good. Jobs created from it stay."
            />
          ))}
      </div>
    </>
  );
}
