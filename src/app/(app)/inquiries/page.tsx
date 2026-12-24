import { notFound } from 'next/navigation';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/ui/page-header';
import { RecordList } from '@/components/ui/record-list';
import { StatusFilter } from '@/components/ui/status-filter';
import { can } from '@/lib/auth/permissions';
import { requireSession } from '@/lib/auth/session';
import { formatDate } from '@/lib/format';
import { INQUIRY_SOURCE_LABELS, INQUIRY_STATUS_LABELS, SERVICE_TYPE_LABELS } from '@/lib/labels';
import { createClient } from '@/lib/supabase/server';
import { statusFilterSchema } from './schemas';

export default async function InquiriesPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[] }>;
}) {
  const { role, companyId } = await requireSession();
  if (!can(role, 'inquiry:read')) notFound();
  const status = statusFilterSchema.parse((await searchParams).status);

  const supabase = await createClient();
  let query = supabase
    .from('inquiries')
    .select('id, customer_name, service_type, source, status, created_at')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false });
  if (status) query = query.eq('status', status);
  const { data, error } = await query;
  if (error) throw new Error(`Listing inquiries failed: ${error.code}`);

  return (
    <>
      <PageHeader
        title="Inquiries"
        actions={can(role, 'inquiry:write') && <Button href="/inquiries/new">New inquiry</Button>}
      />
      <StatusFilter path="/inquiries" labels={INQUIRY_STATUS_LABELS} current={status} />
      <RecordList
        columns={['Customer', 'Service', 'Source', 'Status', 'Received']}
        empty={
          status
            ? `No inquiries with the status “${INQUIRY_STATUS_LABELS[status]}”.`
            : 'No inquiries yet.'
        }
        rows={data.map((inquiry) => ({
          id: inquiry.id,
          href: `/inquiries/${inquiry.id}`,
          title: inquiry.customer_name,
          cells: [
            SERVICE_TYPE_LABELS[inquiry.service_type],
            INQUIRY_SOURCE_LABELS[inquiry.source],
            <Badge key="status" status={inquiry.status} />,
            formatDate(inquiry.created_at),
          ],
        }))}
      />
    </>
  );
}
