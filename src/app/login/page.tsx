import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { roleHome } from '@/lib/auth/permissions';
import { getSessionContext } from '@/lib/auth/session';
import { LoginForms } from './login-forms';
import { nextParamSchema } from './schemas';

export const metadata: Metadata = { title: 'Sign in · Fixwell operations' };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const session = await getSessionContext();
  if (session) redirect(roleHome(session.role));

  const next = nextParamSchema.parse((await searchParams).next);

  return (
    <main>
      <h1 className="text-3xl font-bold tracking-tight">Sign in</h1>
      <p className="mt-2 text-slate-700">
        Use a demo login below, or type one into the form. Each company sees only its own data.
      </p>
      <LoginForms next={next} />
    </main>
  );
}
