import type { SupabaseClient } from '@supabase/supabase-js';
import { cookies } from 'next/headers';

/**
 * Every cookie `@supabase/ssr` keeps for a session: `sb-<project>-auth-token`, its PKCE code
 * verifier and user entry, each split into numbered parts when it is long.
 */
const AUTH_COOKIE = /^sb-.+-auth-token(-code-verifier|-user)?(\.\d+)?$/;

/**
 * Signs this session out and removes its cookies, whatever the auth server answers. The client
 * alone is not enough: it keeps the cookie after a refresh without a verdict, and can then
 * report a successful sign-out. Returns why the server could not be told, if it could not.
 * For server actions only, which may write cookies.
 */
export async function endSession(supabase: SupabaseClient): Promise<string | null> {
  try {
    // Local scope: the demo accounts are shared, so other sessions must stay signed in.
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    return error?.message ?? null;
  } catch (error) {
    return error instanceof Error ? error.message : 'unknown error';
  } finally {
    const store = await cookies();
    for (const { name } of store.getAll()) {
      if (AUTH_COOKIE.test(name)) store.delete(name);
    }
  }
}
