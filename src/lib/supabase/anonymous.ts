// Server only. A client that is nobody: the publishable key, no cookies, and a session, if one
// is signed in on it, that lives only as long as the object.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/database.types';
import type { SupabaseConfig } from '@/lib/env';

const TIMEOUT_MS = 5000;

export function createAnonymousClient({
  url,
  publishableKey,
}: SupabaseConfig): SupabaseClient<Database> {
  return createClient<Database>(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      // A silent service must not hold a visitor's request open.
      fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) }),
    },
  });
}
