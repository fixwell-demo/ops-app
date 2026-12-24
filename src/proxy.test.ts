import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { updateSession } from '@/lib/supabase/proxy';
import { config, proxy } from './proxy';

vi.mock('@/lib/supabase/proxy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/supabase/proxy')>()),
  updateSession: vi.fn(),
}));

const signedIn = (userId: string | null) =>
  vi.mocked(updateSession).mockImplementation(async (_request, response) => ({ response, userId }));

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:54321');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'test-publishable-value');
  signedIn(null);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const nonceOf = (csp: string | null) => /'nonce-([^']+)'/.exec(csp ?? '')?.[1];

const run = (path = '/') => proxy(new NextRequest(`http://localhost:3100${path}`));

describe('proxy', () => {
  it('uses a new nonce for every request', async () => {
    const first = nonceOf((await run()).headers.get('content-security-policy'));
    const second = nonceOf((await run()).headers.get('content-security-policy'));

    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(first).not.toBe(second);
  });

  it('forwards the same nonce to the renderer as it sends to the browser', async () => {
    const { headers } = await run();
    const sent = headers.get('content-security-policy');
    // How NextResponse.next() encodes an overridden request header.
    const forwarded = headers.get('x-middleware-request-content-security-policy');

    expect(nonceOf(sent)).toBeTruthy();
    expect(forwarded).toBe(sent);
  });
});

describe('route protection', () => {
  const PROTECTED = ['/inquiries', '/inquiries/new', '/jobs', '/jobs/123'];
  const PUBLIC = ['/', '/login', '/api/health', '/nope', '/jobsite', '/inquiries-help'];

  it('lets the browser connect to Supabase over http and websockets', async () => {
    const csp = (await run()).headers.get('content-security-policy');

    expect(csp).toContain("connect-src 'self' http://127.0.0.1:54321 ws://127.0.0.1:54321;");
  });

  it.each(PROTECTED)('redirects %s to the login page without a user', async (path) => {
    const response = await run(path);
    const location = new URL(response.headers.get('location') ?? '');

    expect(response.status).toBe(307);
    expect(location.pathname).toBe('/login');
    expect(location.searchParams.get('next')).toBe(path);
    expect(nonceOf(response.headers.get('content-security-policy'))).toBeTruthy();
    expect(response.headers.get('x-middleware-next')).toBeNull();
  });

  it('keeps the query string in next', async () => {
    const response = await run('/jobs/123?tab=notes&x=1');
    const location = new URL(response.headers.get('location') ?? '');

    expect(location.searchParams.get('next')).toBe('/jobs/123?tab=notes&x=1');
    expect([...location.searchParams.keys()]).toEqual(['next']);
  });

  it.each(PROTECTED)('lets a signed-in user through to %s', async (path) => {
    signedIn('user-1');

    const response = await run(path);

    expect(response.status).toBe(200);
    expect(response.headers.get('location')).toBeNull();
  });

  it.each(PUBLIC)('lets anyone through to %s', async (path) => {
    const response = await run(path);

    expect(response.status).toBe(200);
    expect(response.headers.get('location')).toBeNull();
  });

  it('carries refreshed cookies and cache headers onto the redirect', async () => {
    vi.mocked(updateSession).mockImplementation(async (_request, response) => {
      response.cookies.set('sb-session', '', { maxAge: 0 });
      response.headers.set('Cache-Control', 'private, no-store');
      return { response, userId: null };
    });

    const response = await run('/jobs');

    expect(response.status).toBe(307);
    expect(response.headers.get('set-cookie')).toContain('sb-session=;');
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });

  describe('when the session cannot be checked', () => {
    beforeEach(() => {
      vi.mocked(updateSession).mockRejectedValue(new Error('unreachable'));
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    it('redirects a protected path', async () => {
      const response = await run('/jobs');

      expect(response.status).toBe(307);
      expect(response.headers.get('content-security-policy')).toContain("'nonce-");
    });

    it('still serves a public path', async () => {
      const response = await run('/');

      expect(response.status).toBe(200);
      expect(response.headers.get('content-security-policy')).toContain("'nonce-");
    });
  });

  describe('when the session check hangs', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.mocked(updateSession).mockReturnValue(new Promise(() => {}));
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    const after = async (path: string, ms: number) => {
      const settled = vi.fn();
      const pending = run(path);
      void pending.then(settled);
      await vi.advanceTimersByTimeAsync(ms);
      return { pending, settled };
    };

    it('waits for 3 seconds, then redirects a protected path', async () => {
      const { pending, settled } = await after('/jobs', 2999);
      expect(settled).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);

      expect((await pending).status).toBe(307);
    });

    it('then serves a public path', async () => {
      const { pending } = await after('/', 3000);

      expect((await pending).status).toBe(200);
    });
  });

  it('leaves no timer behind when the check answers in time', async () => {
    vi.useFakeTimers();

    await run('/jobs');

    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  it('still serves a public path with the policy when Supabase is not configured', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', undefined);

    const response = await run('/');

    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toContain("connect-src 'self';");
  });
});

describe('proxy matcher', () => {
  const matches = (url: string, headers?: Record<string, string>) =>
    unstable_doesMiddlewareMatch({ config, url, headers });

  it.each(['/', '/apidocs', '/api/health', '/api/nope', '/favicon.ico'])('covers %s', (url) => {
    expect(matches(url)).toBe(true);
  });

  it.each<Record<string, string>>([{ purpose: 'prefetch' }, { 'next-router-prefetch': '1' }])(
    'covers a prefetched document sent with %j',
    (headers) => {
      expect(matches('/', headers)).toBe(true);
    },
  );

  it.each(['/_next/static/chunks/x.js', '/_next/image'])('skips %s', (url) => {
    expect(matches(url)).toBe(false);
  });
});
