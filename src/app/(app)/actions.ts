'use server';

import { redirect } from 'next/navigation';
import { endSession } from '@/lib/supabase/end-session';
import { createClient } from '@/lib/supabase/server';

export async function signOut(): Promise<void> {
  const failure = await endSession(await createClient({ canPersist: true }));
  if (failure) console.error('Sign out failed:', failure);
  redirect('/login');
}
