import { createServerClient } from '@supabase/ssr';
import { isAuthRetryableFetchError } from '@supabase/supabase-js';
import { NextResponse, type NextRequest } from 'next/server';
import type { Database } from '@/lib/database.types';
import { publicEnv } from '@/lib/env';

/** Moves the cookies and headers of one response onto another that replaces it. */
export function carryOver(from: NextResponse, to: NextResponse): NextResponse {
  from.headers.forEach((value, key) => {
    // x-middleware-* are Next's own instructions for one particular response, and
    // cookies are copied one by one below.
    if (key !== 'set-cookie' && !key.startsWith('x-middleware-')) to.headers.set(key, value);
  });
  for (const cookie of from.cookies.getAll()) to.cookies.set(cookie);
  return to;
}

/**
 * Refreshes the session and verifies who is asking. Return the response it gives
 * back (or carry it over): dropping refreshed cookies signs the user out.
 */
export async function updateSession(
  request: NextRequest,
  response: NextResponse,
): Promise<{ response: NextResponse; userId: string | null }> {
  let current = response;

  const supabase = createServerClient<Database>(
    publicEnv.NEXT_PUBLIC_SUPABASE_URL,
    publicEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (cookiesToSet, headers) => {
          for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
          // Built again so that rendering sees the new cookies on the request.
          current = carryOver(
            current,
            NextResponse.next({ request: { headers: request.headers } }),
          );
          for (const { name, value, options } of cookiesToSet) {
            current.cookies.set(name, value, options);
          }
          // Cache headers that keep a response with a session cookie out of shared caches.
          for (const [key, value] of Object.entries(headers)) current.headers.set(key, value);
        },
      },
    },
  );

  // getClaims() verifies the token; getSession() would trust whatever the cookie says.
  // It must run right after the client is created, so a refresh lands in `current`.
  const { data, error } = await supabase.auth.getClaims();
  // No answer is not the same as no session: the caller must not send the visitor to sign in.
  if (isAuthRetryableFetchError(error)) throw error;

  return { response: current, userId: data?.claims.sub ?? null };
}
