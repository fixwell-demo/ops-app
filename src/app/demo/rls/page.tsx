import type { Metadata } from 'next';
import Link from 'next/link';
import { supabaseConfig } from '@/lib/env';
import { CheckPanel } from './check-panel';

// Public by design: a visitor checks the claim without signing in (access-rules.test.ts).

export const metadata: Metadata = { title: 'Tenant isolation, checked live · Fixwell operations' };

const REPOSITORY = 'https://github.com/fixwell-demo/ops-app/tree/main';
const LINK = 'font-medium text-accent underline underline-offset-2';

export default function RlsPage() {
  return (
    <main>
      <h1 className="text-3xl font-bold tracking-tight">Tenant isolation, checked live</h1>
      <p className="mt-3 max-w-2xl text-slate-700">
        Two companies share one database. Every row carries its company, and row-level security
        decides what a signed-in user may read or change from their membership in that company, not
        from anything the app or the browser sends.
      </p>
      <p className="mt-3 max-w-2xl text-slate-700">
        Database tests exercise every policy for every role of both companies. Read the{' '}
        <a href={`${REPOSITORY}/supabase/migrations`} className={LINK}>
          migrations
        </a>{' '}
        and the{' '}
        <a href={`${REPOSITORY}/supabase/tests`} className={LINK}>
          tests
        </a>
        , or run the check below: it signs in as each demo manager and counts what the database lets
        that manager read.
      </p>

      {supabaseConfig() ? (
        <CheckPanel />
      ) : (
        <p role="status" className="mt-6 rounded-md border border-slate-300 bg-white p-3">
          The demo&apos;s database is not connected yet.
        </p>
      )}

      <p className="mt-8 flex flex-wrap gap-x-6 gap-y-2">
        <Link href="/" className={LINK}>
          Home
        </Link>
        <Link href="/login" className={LINK}>
          Sign in with a demo login
        </Link>
      </p>
    </main>
  );
}
