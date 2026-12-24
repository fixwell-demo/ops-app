import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/ui/page-header';
import { can } from '@/lib/auth/permissions';
import { requireSession } from '@/lib/auth/session';

export default async function InquiriesPage() {
  const { role } = await requireSession();
  if (!can(role, 'inquiry:read')) notFound();

  return <PageHeader title="Inquiries" />;
}
