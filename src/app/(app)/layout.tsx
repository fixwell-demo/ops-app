import type { ReactNode } from 'react';
import { AppNav, type NavItem } from '@/components/app-nav';
import { Button } from '@/components/ui/button';
import { can, ROLE_LABELS } from '@/lib/auth/permissions';
import { requireSession, type SessionContext } from '@/lib/auth/session';
import { AuthUnavailableNotice } from '@/components/auth-unavailable';
import { AuthUnavailableError } from '@/lib/supabase/auth-fetch';
import { createClient } from '@/lib/supabase/server';
import { signOut } from './actions';

/** Undefined when it cannot be counted: a number missing from the menu must not take the pages down. */
async function countPendingDrafts(companyId: string): Promise<number | undefined> {
  const supabase = await createClient();
  const { count, error } = await supabase
    .from('reply_drafts')
    .select('id', { count: 'exact', head: true })
    .eq('company_id', companyId)
    .eq('status', 'pending');
  if (error) console.error('Counting pending drafts failed:', error.code || 'unknown error');
  return count ?? undefined;
}

export default async function AppLayout({ children }: { children: ReactNode }) {
  let session: SessionContext;
  try {
    session = await requireSession();
  } catch (error) {
    // The proxy answers 503 first; this is for an outage that starts after its check.
    if (!(error instanceof AuthUnavailableError)) throw error;
    return (
      <main>
        <AuthUnavailableNotice />
      </main>
    );
  }
  const { companyId, companyName, displayName, role } = session;

  const items: NavItem[] = [];
  if (can(role, 'board:read')) items.push({ href: '/board', label: 'Board' });
  if (can(role, 'inquiry:read')) items.push({ href: '/inquiries', label: 'Inquiries' });
  if (can(role, 'draft:read')) {
    const pending = await countPendingDrafts(companyId);
    items.push({ href: '/approvals', label: 'Approvals', pending });
  }
  if (can(role, 'job:read')) {
    items.push({ href: '/jobs', label: role === 'technician' ? 'My jobs' : 'Jobs' });
  }

  return (
    <div className="md:flex md:items-start md:gap-8">
      <header className="-mx-4 -mt-8 mb-6 border-b border-slate-200 bg-white px-4 py-3 sm:-mt-12 md:m-0 md:w-52 md:shrink-0 md:rounded-lg md:border md:p-4">
        <div className="flex items-center justify-between gap-3 md:flex-col md:items-stretch">
          <div className="min-w-0 break-words">
            <p className="font-semibold text-accent">{companyName}</p>
            <p className="text-sm text-slate-600">
              {displayName} · {ROLE_LABELS[role]}
            </p>
          </div>
          <form action={signOut} className="shrink-0 md:order-last">
            <Button type="submit" variant="secondary" className="md:w-full">
              Sign out
            </Button>
          </form>
        </div>
        <AppNav items={items} />
      </header>
      <main className="min-w-0 flex-1">{children}</main>
    </div>
  );
}
