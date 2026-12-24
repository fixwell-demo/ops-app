import { isAuthRetryableFetchError, type AuthError } from '@supabase/supabase-js';
import { createRateLimiter } from '@/lib/rate-limit';

// The auth service sees every call coming from this server, so all visitors share its budget.
// No visitor may spend more of it than this on refreshing sessions.
const refreshes = createRateLimiter({ limit: 10, windowMs: 5 * 60_000 });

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
 * The fetch of one Supabase client, acting for one visitor. It limits the visitor's session
 * refreshes and, given a time limit, gives up on a silent auth service: the first request
 * that fails that way is aborted, and the ones after it are not sent.
 */
export function createAuthFetch(
  clientKey: string,
  { timeoutMs }: { timeoutMs?: number } = {},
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
    if (isRefresh && (tripped || !refreshes.check(clientKey).allowed)) return refused();
    if (tripped) throw new TypeError('The auth service is not responding');

    let response: Response;
    try {
      if (timeoutMs === undefined) {
        response = await fetch(input, init);
      } else {
        const limit = AbortSignal.timeout(timeoutMs);
        const signal = init?.signal ? AbortSignal.any([init.signal, limit]) : limit;
        response = await buffered(await fetch(input, { ...init, signal }));
      }
    } catch (error) {
      tripped = timeoutMs !== undefined;
      if (isRefresh) return refused();
      throw error;
    }

    if (isRefresh && (response.status === 429 || response.status >= 500)) return refused();
    if (isToken && response.ok) failed = false;
    return response;
  };

  return Object.assign(send, { refreshFailed: () => failed });
}
