// Signing in over a stale session, with the real Supabase library over a stubbed fetch.
import { cookies, headers } from 'next/headers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUTH_COOKIE,
  BASE_URL,
  cookieStore,
  grantedSession,
  routes,
  sessionCookie,
} from '@/test/auth-stubs';
import { signIn } from './actions';

vi.mock('next/headers', () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));

let address = 0;

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', BASE_URL);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'test-publishable-value');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.mocked(headers).mockResolvedValue(
    new Headers({ 'x-forwarded-for': `198.51.100.${++address}` }) as Awaited<
      ReturnType<typeof headers>
    >,
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each([
  ['the context lookup fails', () => new Response('{}', { status: 500 }), 'busy'],
  ['the account has no membership', () => Response.json([]), 'Wrong email or password'],
])('a sign-in over a stale cookie when %s', (_name, memberships, message) => {
  it.each([60, -60])('leaves no auth cookie (token expiry %i s)', async (expiresIn) => {
    const store = cookieStore({ [AUTH_COOKIE]: sessionCookie(expiresIn) });
    vi.mocked(cookies).mockResolvedValue(store as unknown as Awaited<ReturnType<typeof cookies>>);
    vi.stubGlobal(
      'fetch',
      routes({
        'grant_type=refresh_token': () => new Response('{}', { status: 429 }),
        'grant_type=password': grantedSession,
        '/auth/v1/user': () => Response.json({ id: 'user-1' }),
        '/rest/v1/memberships': memberships,
        '/logout': () => new Response(null, { status: 204 }),
      }),
    );
    const form = new FormData();
    form.set('email', 'fixwell.dispatcher@example.com');
    form.set('password', 'a-password');

    const result = await signIn(null, form);

    expect(result).toHaveProperty('error', expect.stringContaining(message));
    expect([...store.jar.keys()]).toEqual([]);
  });
});
