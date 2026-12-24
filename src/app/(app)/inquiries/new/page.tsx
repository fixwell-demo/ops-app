import { notFound } from 'next/navigation';
import { BackLink } from '@/components/ui/back-link';
import { Card } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { can } from '@/lib/auth/permissions';
import { requireSession } from '@/lib/auth/session';
import { CreateInquiryForm } from '../create-inquiry-form';

export default async function NewInquiryPage() {
  const { role } = await requireSession();
  if (!can(role, 'inquiry:write')) notFound();

  return (
    <>
      <BackLink href="/inquiries" label="All inquiries" />
      <PageHeader title="New inquiry" description="Use made-up details only." />
      <Card>
        <CreateInquiryForm />
      </Card>
    </>
  );
}
