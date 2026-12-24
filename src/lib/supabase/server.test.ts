// The server client with the real Supabase library over a stubbed fetch.
import { cookies, headers } from 'next/headers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSessionContext } from '@/lib/auth/session';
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

describe('createClient with an expired session', () => {
  it.each([429, 502])('keeps the cookie when the refresh gets %i', async (status) => {
    upstream.mockImplementation(async () => new Response('{}', { status }));

    await expect(loadSessionContext(await createClient())).rejects.toThrow(AuthUnavailableError);
    expect(set).not.toHaveBeenCalled();
  });

  it('removes the cookie when the refresh token is refused', async () => {
    upstream.mockImplementation(async () =>
      Response.json({ code: 'refresh_token_not_found', message: 'no' }, { status: 400 }),
    );

    expect(await loadSessionContext(await createClient())).toBeNull();
    expect(set).toHaveBeenCalledWith('sb-127-auth-token', '', expect.anything());
  });

  it('counts the refreshes of one visitor across clients', async () => {
    upstream.mockImplementation(async () => new Response('{}', { status: 429 }));
    fromIp('198.51.100.99');

    for (let i = 0; i < 12; i++) {
      await loadSessionContext(await createClient()).catch(() => {});
    }

    expect(upstream).toHaveBeenCalledTimes(10);
  });
});
