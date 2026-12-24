import type { CookieMethodsServer } from '@supabase/ssr';
import { AuthApiError, AuthRetryableFetchError } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthUnavailableError } from './auth-fetch';
import { updateSession } from './proxy';

const { getClaims, getSession, createServerClient } = vi.hoisted(() => ({
  getClaims: vi.fn(),
  getSession: vi.fn(),
  createServerClient: vi.fn(),
}));

vi.mock('@supabase/ssr', () => ({ createServerClient }));

let cookieMethods: CookieMethodsServer;

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:54321');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'test-publishable-value');
  createServerClient.mockImplementation(
    (_url: string, _key: string, options: { cookies: CookieMethodsServer }) => {
      cookieMethods = options.cookies;
      return { auth: { getClaims, getSession } };
    },
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

function run() {
  const request = new NextRequest('http://localhost:3100/jobs', {
    headers: { cookie: 'sb-session=old', 'content-security-policy': 'policy' },
  });
  const response = NextResponse.next({ request: { headers: request.headers } });
  response.headers.set('Content-Security-Policy', 'policy');
  return { request, response };
}

describe('updateSession', () => {
  it('returns the verified user id and never reads the unverified session', async () => {
    getClaims.mockResolvedValue({ data: { claims: { sub: 'user-1' } }, error: null });
    const { request, response } = run();

    await expect(updateSession(request, response)).resolves.toEqual({
      response,
      userId: 'user-1',
    });
    expect(getSession).not.toHaveBeenCalled();
  });

  it.each([
    { data: null, error: null },
    { data: null, error: new Error('invalid token') },
  ])('returns no user for %j', async (result) => {
    getClaims.mockResolvedValue(result);
    const { request, response } = run();

    await expect(updateSession(request, response)).resolves.toMatchObject({ userId: null });
  });

  it.each([
    new AuthRetryableFetchError('Bad Gateway', 502),
    new AuthApiError('Too many requests', 429, 'over_request_rate_limit'),
  ])('throws for %o, rather than reporting no user', async (error) => {
    getClaims.mockResolvedValue({ data: null, error });
    const { request, response } = run();

    await expect(updateSession(request, response)).rejects.toThrow(AuthUnavailableError);
  });

  it('gives the client a fetch of its own', async () => {
    getClaims.mockResolvedValue({ data: null, error: null });
    const { request, response } = run();

    await updateSession(request, response);

    expect(createServerClient.mock.calls[0]?.[2]).toHaveProperty('global.fetch');
  });

  it('writes refreshed cookies and cache headers to the browser and the renderer', async () => {
    getClaims.mockImplementation(async () => {
      await cookieMethods.setAll?.([{ name: 'sb-session', value: 'new', options: { path: '/' } }], {
        'Cache-Control': 'private, no-store',
        Pragma: 'no-cache',
      });
      return { data: { claims: { sub: 'user-1' } }, error: null };
    });
    const { request, response } = run();

    const result = await updateSession(request, response);
    const { headers } = result.response;

    expect(result.response.cookies.get('sb-session')?.value).toBe('new');
    expect(headers.get('cache-control')).toBe('private, no-store');
    expect(headers.get('pragma')).toBe('no-cache');
    expect(headers.get('content-security-policy')).toBe('policy');
    // How NextResponse.next() encodes the request headers the renderer will see.
    expect(headers.get('x-middleware-request-cookie')).toBe('sb-session=new');
    expect(headers.get('x-middleware-request-content-security-policy')).toBe('policy');
  });
});
