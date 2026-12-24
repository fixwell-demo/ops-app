import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import type { Database } from '@/lib/database.types';
import { clientAddress } from '@/lib/client-address';
import { publicEnv } from '@/lib/env';
import { AuthUnavailableError, createAuthFetch, isAuthUnavailable } from './auth-fetch';

/** How long one request to the auth service may take before the visitor is answered. */
const AUTH_TIMEOUT_MS = 3000;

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
 *
 * Without an answer from the auth service it throws `AuthUnavailableError`, and the request
 * keeps its cookies. If a refresh succeeded before that, it returns `unavailable` instead,
 * with a response that must still be sent: it holds the only copy of the new session.
 */
export async function updateSession(
  request: NextRequest,
  response: NextResponse,
): Promise<{ response: NextResponse; userId: string | null; unavailable?: boolean }> {
  let current = response;
  const authFetch = createAuthFetch(clientAddress(request.headers), {
    timeoutMs: AUTH_TIMEOUT_MS,
  });

  const supabase = createServerClient<Database>(
    publicEnv.NEXT_PUBLIC_SUPABASE_URL,
    publicEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      global: { fetch: authFetch },
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (cookiesToSet, headers) => {
          // The library empties the session after any refused refresh, this server's own
          // limit included. Without a verdict from the auth service the cookie stays.
          if (authFetch.refreshFailed() && cookiesToSet.every(({ value }) => !value)) return;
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
  const userId = data?.claims.sub ?? null;
  // No answer is not the same as no session: the caller must not send the visitor to sign in.
  if (!userId && (authFetch.refreshFailed() || isAuthUnavailable(error))) {
    if (current === response) throw new AuthUnavailableError();
    return { response: current, userId, unavailable: true };
  }

  return { response: current, userId };
}
