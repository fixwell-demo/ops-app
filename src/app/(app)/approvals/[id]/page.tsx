import Link from 'next/link';
import { notFound } from 'next/navigation';
import { BackLink } from '@/components/ui/back-link';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { DetailList } from '@/components/ui/detail-list';
import { PageHeader } from '@/components/ui/page-header';
import { can } from '@/lib/auth/permissions';
import { requireSession } from '@/lib/auth/session';
import { formatDateTime } from '@/lib/format';
import { DRAFT_ORIGIN_LABELS, DRAFT_STATUS_LABELS, SERVICE_TYPE_LABELS } from '@/lib/labels';
import { createClient } from '@/lib/supabase/server';
import { ApproveForm } from '../approve-form';
import { RejectForm } from '../reject-form';
import { characters, draftIdSchema, FINAL_BODY_MAX } from '../schemas';
import { TextBlock } from '../text-block';

export default async function DraftPage({ params }: { params: Promise<{ id: string }> }) {
  const { role, companyId } = await requireSession();
  if (!can(role, 'draft:read')) notFound();
  const id = draftIdSchema.safeParse((await params).id);
  if (!id.success) notFound();

  const supabase = await createClient();
  const { data: draft, error } = await supabase
    .from('reply_drafts')
    .select(
      'id, inquiry_id, origin, body, status, final_body, decision_note, decided_at, inquiries(customer_name, customer_email, service_type, message), memberships(display_name)',
    )
    .eq('id', id.data)
    .eq('company_id', companyId)
    .maybeSingle();
  if (error) throw new Error(`Reading a draft failed: ${error.code}`);
  if (!draft) notFound();
  const inquiry = draft.inquiries;
  const pending = draft.status === 'pending';
  const canDecide = pending && can(role, 'draft:decide');
  // The outbox is readable by those who decide.
  let queuedTo: string | undefined;
  if (draft.status === 'approved' && can(role, 'draft:decide')) {
    const outbox = await supabase
      .from('outbox')
      .select('to_email')
      .eq('draft_id', draft.id)
      .eq('company_id', companyId)
      .maybeSingle();
    if (outbox.error) throw new Error(`Reading the outbox failed: ${outbox.error.code}`);
    queuedTo = outbox.data?.to_email;
  }

  return (
    <>
      <BackLink href="/approvals" label="All approvals" />
      <PageHeader title={inquiry.customer_name} actions={<Badge status={draft.status} />} />
      <div className="space-y-4">
        <Card>
          <h2 className="text-lg font-semibold">Customer’s message</h2>
          <p className="mt-1 text-sm text-slate-600">
            {SERVICE_TYPE_LABELS[inquiry.service_type]} ·{' '}
            <Link
              href={`/inquiries/${draft.inquiry_id}`}
              className="inline-flex min-h-11 items-center text-accent underline"
            >
              Open inquiry
            </Link>
          </p>
          <TextBlock text={inquiry.message} />
        </Card>
        <Card>
          <h2 className="text-lg font-semibold">Draft as written</h2>
          <p className="mt-1 text-sm text-slate-600">{DRAFT_ORIGIN_LABELS[draft.origin]}</p>
          <TextBlock text={draft.body} />
          {pending && !canDecide && <p className="mt-3">A manager approves replies.</p>}
        </Card>
        {canDecide && (
          <>
            <Card>
              <h2 className="text-lg font-semibold">Approve</h2>
              {inquiry.customer_email === null ? (
                <p className="mt-2">
                  This inquiry has no email address, so a reply cannot be queued.
                </p>
              ) : (
                <>
                  {characters(draft.body) > FINAL_BODY_MAX && (
                    <p className="mt-2 font-medium text-amber-900">
                      This draft is longer than 4000 characters. Shorten it before approving.
                    </p>
                  )}
                  <ApproveForm id={draft.id} draft={draft.body} toEmail={inquiry.customer_email} />
                </>
              )}
            </Card>
            <Card>
              <h2 className="text-lg font-semibold">Reject</h2>
              <RejectForm id={draft.id} />
            </Card>
          </>
        )}
        {!pending && (
          <Card>
            <h2 className="mb-3 text-lg font-semibold">Decision</h2>
            <DetailList
              items={[
                ['Decision', DRAFT_STATUS_LABELS[draft.status]],
                ['Decided by', draft.memberships?.display_name ?? 'a former member'],
                // Set together with the decision.
                ['Decided at', draft.decided_at && formatDateTime(draft.decided_at)],
                ...(queuedTo ? [['Queued to', queuedTo] satisfies [string, string]] : []),
                ...(draft.decision_note
                  ? [['Note', draft.decision_note] satisfies [string, string]]
                  : []),
              ]}
            />
            {draft.final_body !== null && (
              <>
                <h3 className="mt-4 font-semibold">Final text</h3>
                {draft.final_body !== draft.body && (
                  <p className="mt-1 text-sm text-slate-600">Edited before approval</p>
                )}
                <TextBlock text={draft.final_body} />
              </>
            )}
            {draft.status === 'approved' && (
              <p className="mt-3 font-medium">Queued for sending. This demo does not send email.</p>
            )}
          </Card>
        )}
      </div>
    </>
  );
}
