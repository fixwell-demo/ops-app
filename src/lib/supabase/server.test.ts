// The server client with the real Supabase library over a stubbed fetch.
import { cookies, headers } from 'next/headers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSessionContext, requireRole } from '@/lib/auth/session';
import { AUTH_COOKIE, cookieStore, grantedSession, routes, sessionCookie } from '@/test/auth-stubs';
import { AuthUnavailableError } from './auth-fetch';
import { createClient } from './server';

vi.mock('next/headers', () => ({ cookies: vi.fn(), headers: vi.fn() }));

const upstream = vi.fn<typeof fetch>();
const set = vi.fn();

const expired = `base64-${Buffer.from(
  JSON.stringify({
    access_token: 'e30.e30.c2ln',
    refresh_token: 'stale-value',
    expires_at: 1,
    token_type: 'bearer',
    user: { id: 'user-1' },
  }),
).toString('base64url')}`;

// The limiter lives as long as the module, so every test comes from its own address.
let address = 0;
const fromIp = (ip: string) =>
  vi
    .mocked(headers)
    .mockResolvedValue(
      new Headers({ 'x-forwarded-for': ip }) as Awaited<ReturnType<typeof headers>>,
    );

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:54321');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'test-publishable-value');
  vi.stubGlobal('fetch', upstream);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  upstream.mockReset();
  set.mockReset();
  vi.mocked(cookies).mockResolvedValue({
    getAll: () => [{ name: 'sb-127-auth-token', value: expired }],
    set,
  } as unknown as Awaited<ReturnType<typeof cookies>>);
  fromIp(`192.0.2.${++address}`);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('createClient in an action, with an expired session', () => {
  it.each([429, 502])('keeps the cookie when the refresh gets %i', async (status) => {
    upstream.mockImplementation(async () => new Response('{}', { status }));

    await expect(loadSessionContext(await createClient({ canPersist: true }))).rejects.toThrow(
      AuthUnavailableError,
    );
    expect(set).not.toHaveBeenCalled();
  });

  it('removes the cookie when the refresh token is refused', async () => {
    upstream.mockImplementation(async () =>
      Response.json({ code: 'refresh_token_not_found', message: 'no' }, { status: 400 }),
    );

    expect(await loadSessionContext(await createClient({ canPersist: true }))).toBeNull();
    expect(set).toHaveBeenCalledWith('sb-127-auth-token', '', expect.anything());
  });

  it('counts the refreshes of one visitor across clients', async () => {
    upstream.mockImplementation(async () => new Response('{}', { status: 429 }));
    fromIp('198.51.100.99');

    for (let i = 0; i < 12; i++) {
      await loadSessionContext(await createClient({ canPersist: true })).catch(() => {});
    }

    expect(upstream).toHaveBeenCalledTimes(10);
  });
});

describe('createClient in a render, with an expired session', () => {
  it('asks for no refresh and reports no verdict, not "signed out"', async () => {
    // Writing a cookie while rendering throws.
    set.mockImplementation(() => {
      throw new Error('Cookies can only be modified in a Server Action or Route Handler');
    });

    for (let i = 0; i < 3; i++) {
      await expect(loadSessionContext(await createClient())).rejects.toThrow(AuthUnavailableError);
    }

    expect(upstream).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });
});

describe('an action with an expired session', () => {
  it('refreshes once, within the time limit, and writes the rotated cookie', async () => {
    const store = cookieStore({ [AUTH_COOKIE]: sessionCookie(-60) });
    vi.mocked(cookies).mockResolvedValue(store as unknown as Awaited<ReturnType<typeof cookies>>);
    upstream.mockImplementation(
      routes({
        'grant_type=refresh_token': grantedSession,
        '/auth/v1/user': () => Response.json({ id: 'user-1' }),
        '/rest/v1/memberships': () =>
          Response.json([
            {
              company_id: 'company-1',
              role: 'manager',
              display_name: 'Someone',
              companies: { name: 'A company' },
            },
          ]),
      }),
    );

    await expect(requireRole(['manager'])).resolves.toMatchObject({ userId: 'user-1' });
    await loadSessionContext(await createClient({ canPersist: true }));

    const refreshes = upstream.mock.calls.filter(([url]) => String(url).includes('refresh_token'));
    expect(refreshes).toHaveLength(1);
    expect(refreshes[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(store.jar.get(AUTH_COOKIE)).not.toBe(sessionCookie(-60));
    expect(
      Buffer.from(store.jar.get(AUTH_COOKIE)!.slice('base64-'.length), 'base64url').toString(),
    ).toContain('rotated-value');
  });

  it('gives up on a silent refresh at about 3 seconds, cookie kept', async () => {
    upstream.mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    const started = Date.now();

    await expect(requireRole(['manager'])).rejects.toThrow(AuthUnavailableError);

    expect(Date.now() - started).toBeLessThan(4000);
    expect(set).not.toHaveBeenCalled();
  }, 10_000);
});
