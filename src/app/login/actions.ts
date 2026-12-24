'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import type { ActionResult } from '@/lib/action-result';
import { safeNextPath } from '@/lib/auth/next-path';
import { roleHome } from '@/lib/auth/permissions';
import { loadSessionContext } from '@/lib/auth/session';
import { createRateLimiter } from '@/lib/rate-limit';
import { createClient } from '@/lib/supabase/server';
import { loginSchema } from './schemas';

const failures = createRateLimiter({ limit: 5, windowMs: 5 * 60_000 });

const WRONG: ActionResult = { ok: false, error: 'Wrong email or password.' };

/** The first x-forwarded-for hop; without one, everybody shares a key. */
async function clientKey(): Promise<string> {
  const forwarded = (await headers()).get('x-forwarded-for');
  return forwarded?.split(',')[0]?.trim().slice(0, 64) || 'unknown';
}

/** The role of the signed-in user, or null if these credentials do not get anyone in. */
async function authenticate(credentials: { email: string; password: string }) {
  try {
    const supabase = await createClient();
    const { error } = await supabase.auth.signInWithPassword(credentials);
    if (error) return null;

    const session = await loadSessionContext(supabase);
    if (!session) {
      // Local scope: other people may be using the same account.
      await supabase.auth.signOut({ scope: 'local' });
      return null;
    }
    return session.role;
  } catch (error) {
    console.error('Sign in failed:', error instanceof Error ? error.message : error);
    return null;
  }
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
  if (!failures.check(key).allowed) {
    return { ok: false, error: 'Too many attempts. Try again in a few minutes.' };
  }

  const role = await authenticate(parsed.data);
  if (!role) return WRONG;

  failures.refund(key);
  redirect(safeNextPath(formData.get('next'), roleHome(role)));
}
