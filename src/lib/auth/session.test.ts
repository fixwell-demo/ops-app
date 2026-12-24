import { AuthApiError, AuthRetryableFetchError, type AuthError } from '@supabase/supabase-js';
import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthUnavailableError, createAuthFetch, trackAuthFetch } from '@/lib/supabase/auth-fetch';
import { createClient } from '@/lib/supabase/server';
import { ForbiddenError, getSessionContext, requireRole, requireSession } from './session';

vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

const eq = vi.fn();
const order = vi.fn();
let claims: { sub: string } | null;
let authError: AuthError | null;
let row: object | null;

const query = {
  select: () => query,
  eq: (column: string, value: string) => {
    eq(column, value);
    return query;
  },
  order: (column: string, options: { ascending: boolean }) => {
    order(column, options);
    return query;
  },
  limit: () => query,
  maybeSingle: async () => ({ data: row, error: null }),
};

const client = {
  auth: { getClaims: async () => ({ data: claims && { claims }, error: authError }) },
  from: () => query,
};

beforeEach(() => {
  vi.clearAllMocks();
  claims = { sub: 'user-1' };
  authError = null;
  row = {
    company_id: 'company-1',
    role: 'dispatcher',
    display_name: 'Someone',
    companies: { name: 'A company' },
  };
  vi.mocked(createClient).mockResolvedValue(
    client as unknown as Awaited<ReturnType<typeof createClient>>,
  );
});

describe('getSessionContext', () => {
  it('reads the membership of the verified user only', async () => {
    expect(await getSessionContext()).toEqual({
      userId: 'user-1',
      companyId: 'company-1',
      companyName: 'A company',
      role: 'dispatcher',
      displayName: 'Someone',
    });
    expect(eq).toHaveBeenCalledWith('user_id', 'user-1');
  });

  it('takes the oldest membership', async () => {
    await getSessionContext();

    expect(order.mock.calls[0]).toEqual(['created_at', { ascending: true }]);
  });

  it('is null without a verified user', async () => {
    claims = null;

    expect(await getSessionContext()).toBeNull();
    expect(eq).not.toHaveBeenCalled();
  });

  it('is null without a membership', async () => {
    row = null;

    expect(await getSessionContext()).toBeNull();
  });
});

describe('requireRole', () => {
  it('returns the session for an allowed role', async () => {
    await expect(requireRole(['dispatcher'])).resolves.toMatchObject({ userId: 'user-1' });
  });

  it('asks for a client that may write cookies, as only actions call it', async () => {
    await requireRole(['dispatcher']);

    expect(createClient).toHaveBeenCalledWith({ canPersist: true });
  });

  it('throws for another role and without a session', async () => {
    await expect(requireRole(['manager'])).rejects.toThrow(ForbiddenError);
    claims = null;
    await expect(requireRole(['dispatcher'])).rejects.toThrow(ForbiddenError);
  });
});

describe('when the auth service gives no answer', () => {
  beforeEach(() => {
    claims = null;
  });

  it.each([
    new AuthRetryableFetchError('Bad Gateway', 502),
    new AuthApiError('Too many requests', 429, 'over_request_rate_limit'),
  ])('does not report %o as signed out', async (error) => {
    authError = error;

    await expect(getSessionContext()).rejects.toThrow(AuthUnavailableError);
    await expect(requireSession()).rejects.toThrow(AuthUnavailableError);
    expect(redirect).not.toHaveBeenCalled();
  });

  it('reports a refused token as signed out', async () => {
    authError = new AuthApiError('Invalid Refresh Token', 400, 'refresh_token_not_found');

    expect(await getSessionContext()).toBeNull();
  });

  // The library can answer "no session" without an error when another of its own reads ran
  // the failed refresh first.
  it('knows about a failed refresh from the fetch of the client', async () => {
    const authFetch = createAuthFetch('someone');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    await authFetch('http://127.0.0.1:54321/auth/v1/token?grant_type=refresh_token');
    vi.unstubAllGlobals();
    const tracked = { ...client };
    trackAuthFetch(tracked, authFetch);
    vi.mocked(createClient).mockResolvedValue(
      tracked as unknown as Awaited<ReturnType<typeof createClient>>,
    );

    await expect(getSessionContext()).rejects.toThrow(AuthUnavailableError);
  });
});
