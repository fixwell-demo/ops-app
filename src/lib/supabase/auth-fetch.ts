import { isAuthRetryableFetchError, type AuthError } from '@supabase/supabase-js';
import { createRateLimiter } from '@/lib/rate-limit';

// The auth service sees every call coming from this server, so all visitors share its budget.
// No visitor may spend more of it than this on refreshing sessions.
const refreshes = createRateLimiter({ limit: 10, windowMs: 5 * 60_000 });

/** How long one request to the auth service may take before the visitor is answered. */
export const AUTH_TIMEOUT_MS = 3000;

export type AuthFetch = typeof fetch & {
  /** A session refresh got no verdict: the session may be fine and must not be dropped. */
  refreshFailed(): boolean;
};

/** The auth service gave no answer about the caller. Not the same as "signed out". */
export class AuthUnavailableError extends Error {
  constructor() {
    super('The sign-in service is not responding');
    this.name = 'AuthUnavailableError';
  }
}

export function isAuthUnavailable(error: AuthError | null): boolean {
  return isAuthRetryableFetchError(error) || error?.status === 429;
}

const clients = new WeakMap<object, AuthFetch>();

/** Lets code that only holds the client ask about its refreshes. */
export function trackAuthFetch(client: object, authFetch: AuthFetch): void {
  clients.set(client, authFetch);
}

export const refreshFailed = (client: object): boolean =>
  clients.get(client)?.refreshFailed() ?? false;

/**
 * What the library is told when a refresh got no verdict. It retries network and server
 * errors with backoff for up to 30 seconds, but not a 429.
 */
const tooManyRequests = () =>
  Response.json(
    { code: 'over_request_rate_limit', message: 'Session refresh is not available' },
    { status: 429 },
  );

const NO_BODY = [101, 204, 205, 304];

/** Reads the whole answer while the time limit still applies to it. */
async function buffered(response: Response): Promise<Response> {
  const body = await response.arrayBuffer();
  return new Response(NO_BODY.includes(response.status) ? null : body, response);
}

/**
 * The requests that checking a session makes: the refresh, the signing keys, and the user for
 * a token signed with a shared secret. Signing in and out are never cut short.
 */
const isSessionCheck = (path: string, isRefresh: boolean) =>
  isRefresh || path.endsWith('/auth/v1/.well-known/jwks.json') || path.endsWith('/auth/v1/user');

/**
 * The fetch of one Supabase client, acting for one visitor. It limits the visitor's session
 * refreshes, or with `refresh: false` sends none. Given a time limit, it gives up on a silent
 * auth service while checking a session: the first request that fails that way is aborted,
 * and the ones after it are not sent.
 */
export function createAuthFetch(
  clientKey: string,
  { timeoutMs, refresh = true }: { timeoutMs?: number; refresh?: boolean } = {},
): AuthFetch {
  let failed = false;
  let tripped = false;

  const refused = () => {
    failed = true;
    return tooManyRequests();
  };

  const send: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    // Database, storage and the rest are not this wrapper's business.
    if (!url.pathname.includes('/auth/v1/')) return fetch(input, init);

    const isToken = url.pathname.endsWith('/auth/v1/token');
    const isRefresh = isToken && url.searchParams.get('grant_type') === 'refresh_token';
    if (isRefresh && (!refresh || tripped || !refreshes.check(clientKey).allowed)) {
      return refused();
    }
    const limitMs = isSessionCheck(url.pathname, isRefresh) ? timeoutMs : undefined;
    if (tripped && limitMs !== undefined) throw new TypeError('The auth service is not responding');

    let response: Response;
    try {
      if (limitMs === undefined) {
        response = await fetch(input, init);
      } else {
        const limit = AbortSignal.timeout(limitMs);
        const signal = init?.signal ? AbortSignal.any([init.signal, limit]) : limit;
        response = await buffered(await fetch(input, { ...init, signal }));
      }
    } catch (error) {
      tripped ||= limitMs !== undefined;
      if (isRefresh) return refused();
      throw error;
    }

    if (isRefresh && (response.status === 429 || response.status >= 500)) return refused();
    if (isToken && response.ok) failed = false;
    return response;
  };

  return Object.assign(send, { refreshFailed: () => failed });
}
