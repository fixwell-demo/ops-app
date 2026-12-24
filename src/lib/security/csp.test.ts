import { describe, expect, it } from 'vitest';
import { buildCsp } from './csp';

const nonce = 'dGVzdC1ub25jZQ==';

function directives(csp: string): Map<string, string[]> {
  return new Map(
    csp.split(';').map((part) => {
      const [name = '', ...values] = part.trim().split(/\s+/);
      return [name, values];
    }),
  );
}

describe('buildCsp in production', () => {
  const csp = buildCsp({ nonce, isDev: false });
  const parsed = directives(csp);

  it('allows scripts and styles by nonce', () => {
    expect(parsed.get('script-src')).toEqual(["'self'", `'nonce-${nonce}'`, "'strict-dynamic'"]);
    expect(parsed.get('style-src')).toEqual(["'self'", `'nonce-${nonce}'`]);
  });

  it('locks down framing, plugins, base URI and form targets', () => {
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
  });

  it('restricts the remaining sources to this origin', () => {
    expect(parsed.get('default-src')).toEqual(["'self'"]);
    expect(parsed.get('img-src')).toEqual(["'self'", 'blob:', 'data:']);
    expect(parsed.get('font-src')).toEqual(["'self'"]);
    expect(parsed.get('connect-src')).toEqual(["'self'"]);
  });

  it('has no unsafe sources', () => {
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).not.toContain('unsafe-inline');
  });
});

describe('buildCsp in development', () => {
  const parsed = directives(buildCsp({ nonce, isDev: true }));

  it('allows eval for React debugging and inline styles for the dev overlay', () => {
    expect(parsed.get('script-src')).toContain("'unsafe-eval'");
    expect(parsed.get('style-src')).toEqual(["'self'", "'unsafe-inline'"]);
  });
});

describe('buildCsp with a Supabase URL', () => {
  const connectSrc = (supabaseUrl: string) =>
    directives(buildCsp({ nonce, isDev: false, supabaseUrl })).get('connect-src');

  it('adds the https and wss origins', () => {
    expect(connectSrc('https://abc.supabase.co')).toEqual([
      "'self'",
      'https://abc.supabase.co',
      'wss://abc.supabase.co',
    ]);
  });

  it('adds the http and ws origins for the local stack', () => {
    expect(connectSrc('http://127.0.0.1:54321')).toEqual([
      "'self'",
      'http://127.0.0.1:54321',
      'ws://127.0.0.1:54321',
    ]);
  });

  it('drops any path and keeps the origin only', () => {
    expect(connectSrc('https://abc.supabase.co/rest/v1?x=1')).toEqual([
      "'self'",
      'https://abc.supabase.co',
      'wss://abc.supabase.co',
    ]);
  });

  it.each(['not a url', '', 'ftp://abc.supabase.co'])('throws on %j', (supabaseUrl) => {
    expect(() => buildCsp({ nonce, isDev: false, supabaseUrl })).toThrow();
  });
});
