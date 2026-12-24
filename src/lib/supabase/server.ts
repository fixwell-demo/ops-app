import { createServerClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { cookies, headers } from 'next/headers';
import { clientAddress } from '@/lib/client-address';
import type { Database } from '@/lib/database.types';
import { publicEnv } from '@/lib/env';
import { AUTH_TIMEOUT_MS, createAuthFetch, trackAuthFetch } from './auth-fetch';

/**
 * Acts as the signed-in user, so row-level security applies. Create one per request
 * and never keep it in a module variable.
 *
 * Pass `canPersist` in server actions and route handlers, which can write cookies. A render
 * cannot, so its client never refreshes the session: the rotated token would be lost. The
 * proxy refreshes before a render; if that failed, the render gets no verdict either.
 */
export async function createClient({ canPersist = false } = {}): Promise<SupabaseClient<Database>> {
  const cookieStore = await cookies();
  const authFetch = createAuthFetch(
    clientAddress(await headers()),
    canPersist ? { timeoutMs: AUTH_TIMEOUT_MS } : { refresh: false },
  );

  const client = createServerClient<Database>(
    publicEnv.NEXT_PUBLIC_SUPABASE_URL,
    publicEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      global: { fetch: authFetch },
      cookies: {
        getAll: () => cookieStore.getAll(),
        setAll: (cookiesToSet) => {
          // As in the proxy: without a verdict on the refresh the session cookie stays.
          if (authFetch.refreshFailed() && cookiesToSet.every(({ value }) => !value)) return;
          try {
            for (const { name, value, options } of cookiesToSet) {
              cookieStore.set(name, value, options);
            }
          } catch {
            // A render cannot write cookies. No new token can arrive here, because its client
            // does not refresh: this is at most the removal of a session that is already dead.
          }
        },
      },
    },
  );
  trackAuthFetch(client, authFetch);
  return client;
}
