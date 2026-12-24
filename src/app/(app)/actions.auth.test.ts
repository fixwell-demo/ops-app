// Signing out with the real Supabase library over a stubbed fetch and cookie store.
import { cookies, headers } from 'next/headers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_COOKIE, BASE_URL, cookieStore, routes, sessionCookie } from '@/test/auth-stubs';
import { signOut } from './actions';

vi.mock('next/headers', () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));

// The limiter lives as long as the module, so every test comes from its own address.
let address = 0;

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', BASE_URL);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'test-publishable-value');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.mocked(headers).mockResolvedValue(
    new Headers({ 'x-forwarded-for': `192.0.2.${++address}` }) as Awaited<
      ReturnType<typeof headers>
    >,
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function withCookies(initial: Record<string, string>) {
  const store = cookieStore(initial);
  vi.mocked(cookies).mockResolvedValue(store as unknown as Awaited<ReturnType<typeof cookies>>);
  return store;
}

describe.each([
  ['still valid for a minute', 60],
  ['expired', -60],
])('signOut with an access token %s', (_name, expiresIn) => {
  it.each([429, 502])('leaves no auth cookie when the refresh gets %i', async (status) => {
    const store = withCookies({
      [AUTH_COOKIE]: sessionCookie(expiresIn),
      [`${AUTH_COOKIE}-code-verifier`]: 'verifier',
      theme: 'dark',
    });
    vi.stubGlobal(
      'fetch',
      routes({
        'grant_type=refresh_token': () => new Response('{}', { status }),
        '/logout': () => new Response(null, { status: 204 }),
      }),
    );

    await expect(signOut()).rejects.toThrow('redirect:/login');

    expect([...store.jar.keys()]).toEqual(['theme']);
  });
});

it('removes every part of a long session cookie', async () => {
  const value = sessionCookie(60);
  const store = withCookies({
    [`${AUTH_COOKIE}.0`]: value.slice(0, 50),
    [`${AUTH_COOKIE}.1`]: value.slice(50),
  });
  vi.stubGlobal(
    'fetch',
    routes({
      'grant_type=refresh_token': () => new Response('{}', { status: 429 }),
      '/logout': () => new Response(null, { status: 204 }),
    }),
  );

  await expect(signOut()).rejects.toThrow('redirect:/login');

  expect([...store.jar.keys()]).toEqual([]);
});
