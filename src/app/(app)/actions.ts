'use server';

import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';

export async function signOut(): Promise<void> {
  const supabase = await createClient();
  // Local scope: the demo accounts are shared, so other sessions must stay signed in.
  const { error } = await supabase.auth.signOut({ scope: 'local' });
  // The session cookie is removed even when the auth server does not answer.
  if (error) console.error('Sign out failed:', error.message);
  redirect('/login');
}
