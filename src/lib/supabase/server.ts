import { createServerClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { cookies, headers } from 'next/headers';
import { clientAddress } from '@/lib/client-address';
import type { Database } from '@/lib/database.types';
import { publicEnv } from '@/lib/env';
import { createAuthFetch, trackAuthFetch } from './auth-fetch';

/**
 * Acts as the signed-in user, so row-level security applies. Create one per request
 * and never keep it in a module variable.
 */
export async function createClient(): Promise<SupabaseClient<Database>> {
  const cookieStore = await cookies();
  const authFetch = createAuthFetch(clientAddress(await headers()));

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
            // Server components cannot write cookies. Nothing is lost: the proxy
            // refreshes the session before they render.
          }
        },
      },
    },
  );
  trackAuthFetch(client, authFetch);
  return client;
}
