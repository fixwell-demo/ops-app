import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { config, proxy } from './proxy';

const nonceOf = (csp: string | null) => /'nonce-([^']+)'/.exec(csp ?? '')?.[1];

const run = () => proxy(new NextRequest('http://localhost:3100/'));

describe('proxy', () => {
  it('uses a new nonce for every request', () => {
    const first = nonceOf(run().headers.get('content-security-policy'));
    const second = nonceOf(run().headers.get('content-security-policy'));

    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(first).not.toBe(second);
  });

  it('forwards the same nonce to the renderer as it sends to the browser', () => {
    const { headers } = run();
    const sent = headers.get('content-security-policy');
    // How NextResponse.next() encodes an overridden request header.
    const forwarded = headers.get('x-middleware-request-content-security-policy');

    expect(nonceOf(sent)).toBeTruthy();
    expect(forwarded).toBe(sent);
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
