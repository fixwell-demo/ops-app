// The proxy on a server that has no Supabase settings.
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { updateSession } from '@/lib/supabase/proxy';
import { proxy } from './proxy';

vi.mock('@/lib/supabase/proxy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/supabase/proxy')>()),
  updateSession: vi.fn(),
}));

const upstream = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv('SUPABASE_URL', undefined);
  vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', undefined);
  vi.stubGlobal('fetch', upstream);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const run = (path: string, init?: { method?: string; headers?: Record<string, string> }) =>
  proxy(new NextRequest(`http://localhost:3100${path}`, init));

describe('proxy without Supabase settings', () => {
  it.each(['/', '/login', '/api/health'])(
    'serves %s with a policy that connects only to itself',
    async (path) => {
      const response = await run(path);

      expect(response.status).toBe(200);
      expect(response.headers.get('x-middleware-next')).toBe('1');
      expect(response.headers.get('content-security-policy')).toContain("connect-src 'self';");
      expect(updateSession).not.toHaveBeenCalled();
      expect(upstream).not.toHaveBeenCalled();
    },
  );

  it.each<[string, { method?: string; headers?: Record<string, string> }]>([
    ['/jobs', {}],
    ['/approvals/123', {}],
    ['/board', {}],
    ['/inquiries', { method: 'POST', headers: { 'next-action': 'abc' } }],
  ])('answers %s %j with the 503 page', async (path, init) => {
    const response = await run(path, init);
    const html = await response.text();

    expect(response.status).toBe(503);
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-security-policy')).toContain("connect-src 'self';");
    expect(html).toContain("The demo's database is not connected yet.");
    expect(html).not.toContain('sign-in service');
    expect(html).toContain('Fictional company, demo data');
    expect(updateSession).not.toHaveBeenCalled();
    expect(upstream).not.toHaveBeenCalled();
  });
});
