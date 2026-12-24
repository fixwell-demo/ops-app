'use server';

import { isAuthRetryableFetchError, type AuthError } from '@supabase/supabase-js';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import type { ActionResult } from '@/lib/action-result';
import { safeNextPath } from '@/lib/auth/next-path';
import { roleHome } from '@/lib/auth/permissions';
import { loadSessionContext, type Role } from '@/lib/auth/session';
import { createRateLimiter } from '@/lib/rate-limit';
import { createClient } from '@/lib/supabase/server';
import { loginSchema, nextParamSchema } from './schemas';

// Every sign-in reaches the auth service from this server's address and draws on one budget
// there, so each client is limited twice: on all attempts, and more tightly on failed ones.
const attempts = createRateLimiter({ limit: 20, windowMs: 5 * 60_000 });
const failures = createRateLimiter({ limit: 5, windowMs: 5 * 60_000 });

const WRONG: ActionResult = { ok: false, error: 'Wrong email or password.' };
const LIMITED: ActionResult = {
  ok: false,
  error: 'Too many attempts. Try again in a few minutes.',
};
const BUSY: ActionResult = { ok: false, error: 'Sign-in is busy right now. Try again shortly.' };

/** The first x-forwarded-for hop; without one, everybody shares a key. */
async function clientKey(): Promise<string> {
  const forwarded = (await headers()).get('x-forwarded-for');
  return forwarded?.split(',')[0]?.trim().slice(0, 64) || 'unknown';
}

/** Only a 4xx other than "too many requests" says anything about the credentials. */
function isUnavailable(error: AuthError): boolean {
  if (isAuthRetryableFetchError(error)) return true;
  const { status } = error;
  return status === undefined || status < 400 || status === 429 || status >= 500;
}

/** Never logs the error message: it can quote what was typed. */
function unavailable(cause: string): 'unavailable' {
  console.error(`Sign-in unavailable: ${cause}`);
  return 'unavailable';
}

/** The role of the signed-in user, or why nobody was signed in. */
async function authenticate(credentials: {
  email: string;
  password: string;
}): Promise<{ role: Role } | 'refused' | 'unavailable'> {
  let supabase: Awaited<ReturnType<typeof createClient>>;
  try {
    supabase = await createClient();
    const { error } = await supabase.auth.signInWithPassword(credentials);
    if (error) {
      return isUnavailable(error) ? unavailable(`auth status ${error.status}`) : 'refused';
    }
  } catch (error) {
    return unavailable(error instanceof Error ? error.name : 'unknown error');
  }

  try {
    const session = await loadSessionContext(supabase);
    if (session) return { role: session.role };
  } catch (error) {
    console.error('Sign in failed:', error instanceof Error ? error.message : error);
  }
  // Signed in but not let in: the session cookie must not stay. Local scope, because other
  // people may be using the same account.
  await supabase.auth.signOut({ scope: 'local' }).catch(() => {
    console.error('Sign out after a refused sign-in failed');
  });
  return 'refused';
}

export async function signIn(
  _previous: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const parsed = loginSchema.safeParse({
    email: formData.get('email'),
    password: formData.get('password'),
  });
  if (!parsed.success) {
    return {
      ok: false,
      error: 'Check the highlighted fields.',
      fieldErrors: z.flattenError(parsed.error).fieldErrors,
    };
  }

  const key = await clientKey();
  if (!attempts.check(key).allowed || !failures.check(key).allowed) return LIMITED;

  const result = await authenticate(parsed.data);
  if (result === 'refused') return WRONG;

  failures.refund(key);
  if (result === 'unavailable') return BUSY;

  const next = nextParamSchema.parse(formData.get('next') ?? undefined);
  redirect(safeNextPath(next, roleHome(result.role)));
}
