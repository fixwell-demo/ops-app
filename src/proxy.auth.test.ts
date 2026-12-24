// The proxy with the real Supabase client over a stubbed fetch: what the library does with a
// failed refresh is the thing under test.
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { proxy } from './proxy';

const upstream = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:54321');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'test-publishable-value');
  upstream.mockReset();
  vi.stubGlobal('fetch', upstream);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A session cookie, well formed and expired: the library refreshes it before anything else. */
const expired = `base64-${Buffer.from(
  JSON.stringify({
    access_token: 'e30.e30.c2ln',
    refresh_token: 'stale-value',
    expires_at: 1,
    token_type: 'bearer',
    user: { id: 'user-1' },
  }),
).toString('base64url')}`;
const COOKIE = `sb-127-auth-token=${expired}`;

// The limiter lives as long as the module, so every test comes from its own address.
let address = 0;
const newAddress = () => `203.0.113.${++address}`;

function visit(path: string, from = newAddress()) {
  const request = new NextRequest(`http://localhost:3100${path}`, {
    headers: { cookie: COOKIE, 'x-forwarded-for': from },
  });
  return { request, response: proxy(request) };
}

const refreshCalls = () =>
  upstream.mock.calls.filter(([url]) => String(url).includes('grant_type=refresh_token'));

const rateLimited = () =>
  Response.json({ code: 'over_request_rate_limit', message: 'slow down' }, { status: 429 });

function expectUntouched(request: NextRequest, response: Response) {
  expect(response.headers.get('set-cookie')).toBeNull();
  expect(request.headers.get('cookie')).toBe(COOKIE);
}

describe('proxy with an expired session', () => {
  it('signs a visitor out whose refresh token is refused', async () => {
    upstream.mockImplementation(async () =>
      Response.json({ code: 'refresh_token_not_found', message: 'no' }, { status: 400 }),
    );

    const response = await visit('/jobs').response;

    expect(response.status).toBe(307);
    expect(response.headers.get('set-cookie')).toContain('sb-127-auth-token=;');
  });

  it.each<[string, () => Promise<Response>]>([
    ['a 429', async () => rateLimited()],
    ['a 429 that is not JSON', async () => new Response('<html>', { status: 429 })],
    ['a 502', async () => new Response('<html>', { status: 502 })],
    ['no connection', () => Promise.reject(new TypeError('fetch failed'))],
  ])('keeps the cookie and answers 503 on a protected path: %s', async (_name, answer) => {
    upstream.mockImplementation(answer);

    const { request, response } = visit('/jobs');

    expect((await response).status).toBe(503);
    expectUntouched(request, await response);
    expect(refreshCalls()).toHaveLength(1);
  });

  it.each(['/', '/login'])('renders %s as usual after a 429, cookie kept', async (path) => {
    upstream.mockImplementation(async () => rateLimited());

    const { request, response } = visit(path);

    expect((await response).status).toBe(200);
    expect((await response).headers.get('x-middleware-next')).toBe('1');
    expect((await response).headers.get('x-middleware-request-cookie')).toBe(COOKIE);
    expectUntouched(request, await response);
  });

  it('makes no upstream call for the 11th refresh of a visitor within 5 minutes', async () => {
    upstream.mockImplementation(async () =>
      Response.json({ code: 'refresh_token_not_found', message: 'no' }, { status: 400 }),
    );
    const from = newAddress();
    for (let i = 0; i < 10; i++) await visit('/jobs', from).response;
    expect(refreshCalls()).toHaveLength(10);
    upstream.mockClear();

    const { request, response } = visit('/jobs', from);

    expect((await response).status).toBe(503);
    expectUntouched(request, await response);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('aborts a silent auth service at about 3 seconds and leaves nothing running', async () => {
    upstream.mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    const started = Date.now();

    const { request, response } = visit('/jobs');

    expect((await response).status).toBe(503);
    expect(Date.now() - started).toBeGreaterThanOrEqual(2900);
    expect(Date.now() - started).toBeLessThan(4000);
    expectUntouched(request, await response);
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(upstream.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  }, 10_000);

  it('keeps a rotated session when a later request of the check fails', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: 'key-1' })).toString(
      'base64url',
    );
    const claims = Buffer.from(JSON.stringify({ sub: 'user-1', exp: 4_000_000_000 })).toString(
      'base64url',
    );
    upstream.mockImplementation(async (url) =>
      String(url).includes('grant_type=refresh_token')
        ? Response.json({
            access_token: `${header}.${claims}.c2ln`,
            refresh_token: 'rotated-value',
            expires_in: 3600,
            token_type: 'bearer',
            user: { id: 'user-1' },
          })
        : new Response('<html>', { status: 503 }),
    );

    const response = await visit('/jobs').response;

    expect(response.status).toBe(503);
    expect(response.headers.get('set-cookie')).toContain('sb-127-auth-token=base64-');
  });
});
