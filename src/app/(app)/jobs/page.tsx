import { PageHeader } from '@/components/ui/page-header';
import { requireSession } from '@/lib/auth/session';

export default async function JobsPage() {
  const { role } = await requireSession();

  return <PageHeader title={role === 'technician' ? 'My jobs' : 'Jobs'} />;
}
