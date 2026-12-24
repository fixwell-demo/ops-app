import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { roleHome } from '@/lib/auth/permissions';
import { getSessionContext } from '@/lib/auth/session';
import { supabaseConfig } from '@/lib/env';
import { AuthUnavailableError } from '@/lib/supabase/auth-fetch';
import { AuthUnavailableNotice } from '@/components/auth-unavailable';
import { LoginForms } from './login-forms';
import { nextParamSchema } from './schemas';

export const metadata: Metadata = { title: 'Sign in · Fixwell operations' };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  if (!supabaseConfig()) {
    return (
      <main>
        <h1 className="text-3xl font-bold tracking-tight">Sign in</h1>
        <p role="status" className="mt-4 rounded-md border border-slate-300 bg-white p-3">
          The demo&apos;s database is not connected yet. Sign-in will work once it is.
        </p>
      </main>
    );
  }

  // Without an answer the form is still shown: nobody is redirected, so nothing loops.
  const session = await getSessionContext().catch((error: unknown) => {
    if (error instanceof AuthUnavailableError) return 'unavailable' as const;
    throw error;
  });
  if (session && session !== 'unavailable') redirect(roleHome(session.role));

  const next = nextParamSchema.parse((await searchParams).next);

  return (
    <main>
      <h1 className="text-3xl font-bold tracking-tight">Sign in</h1>
      <p className="mt-2 text-slate-700">
        Use a demo login below, or type one into the form. Each company sees only its own data.
      </p>
      {session === 'unavailable' && <AuthUnavailableNotice />}
      <LoginForms next={next} />
    </main>
  );
}
