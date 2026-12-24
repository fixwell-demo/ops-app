import { notFound } from 'next/navigation';
import { Badge } from '@/components/ui/badge';
import { PageHeader } from '@/components/ui/page-header';
import { RecordList } from '@/components/ui/record-list';
import { can } from '@/lib/auth/permissions';
import { requireSession } from '@/lib/auth/session';
import { formatAge, formatDateTime } from '@/lib/format';
import { DRAFT_ORIGIN_LABELS, SERVICE_TYPE_LABELS } from '@/lib/labels';
import { createClient } from '@/lib/supabase/server';
import { excerpt } from './rules';
import { viewSchema } from './schemas';
import { ViewTabs } from './view-tabs';

const DECIDED_SHOWN = 20;

export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string | string[] }>;
}) {
  const { role, companyId } = await requireSession();
  if (!can(role, 'draft:read')) notFound();
  const view = viewSchema.parse((await searchParams).view);

  const supabase = await createClient();
  const drafts = supabase
    .from('reply_drafts')
    .select(
      'id, origin, status, created_at, decided_at, inquiries(customer_name, service_type, message)',
    )
    .eq('company_id', companyId);
  const { data, error } = await (view === 'pending'
    ? drafts.eq('status', 'pending').order('created_at', { ascending: true })
    : drafts
        .neq('status', 'pending')
        .order('decided_at', { ascending: false })
        .limit(DECIDED_SHOWN));
  if (error) throw new Error(`Listing drafts failed: ${error.code}`);

  return (
    <>
      <PageHeader
        title="Approvals"
        description="Approved replies are queued. This demo does not send email."
      />
      <ViewTabs current={view} />
      <RecordList
        columns={[
          'Customer',
          'Service',
          'Message',
          'Draft',
          view === 'pending' ? 'Waiting' : 'Decided',
          'Status',
        ]}
        empty={
          view === 'pending'
            ? 'No drafts are waiting for a decision.'
            : 'No drafts have been decided yet.'
        }
        rows={data.map((draft) => ({
          id: draft.id,
          href: `/approvals/${draft.id}`,
          title: draft.inquiries.customer_name,
          cells: [
            SERVICE_TYPE_LABELS[draft.inquiries.service_type],
            <span key="message" className="wrap-anywhere">
              {excerpt(draft.inquiries.message)}
            </span>,
            DRAFT_ORIGIN_LABELS[draft.origin],
            // Set together with the decision.
            view === 'decided' && draft.decided_at
              ? formatDateTime(draft.decided_at)
              : formatAge(draft.created_at),
            <Badge key="status" status={draft.status} />,
          ],
        }))}
      />
    </>
  );
}
