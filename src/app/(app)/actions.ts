'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';

/** The session cookie of `@supabase/ssr`, split into numbered parts when it is long. */
const SESSION_COOKIE = /^sb-.+-auth-token(\.\d+)?$/;

export async function signOut(): Promise<void> {
  const supabase = await createClient();
  // Local scope: the demo accounts are shared, so other sessions must stay signed in.
  const { error } = await supabase.auth.signOut({ scope: 'local' });
  if (error) {
    console.error('Sign out failed:', error.message);
    // The session cookie is removed even when the auth server does not answer. The client
    // keeps it when it could not refresh the session, so it is removed here.
    const store = await cookies();
    for (const { name } of store.getAll()) {
      if (SESSION_COOKIE.test(name)) store.delete(name);
    }
  }
  redirect('/login');
}
