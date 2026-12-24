import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuthFetch } from './auth-fetch';

const BASE = 'http://127.0.0.1:54321';
const REFRESH = `${BASE}/auth/v1/token?grant_type=refresh_token`;
const upstream = vi.fn<typeof fetch>();

beforeEach(() => {
  upstream.mockReset();
  upstream.mockImplementation(async () => Response.json({ ok: true }));
  vi.stubGlobal('fetch', upstream);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Resolves only when the request is aborted, as a real fetch to a silent server does. */
const hang: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
  });

// The limiter lives as long as the module, so every test is a client of its own.
let client = 0;
const key = () => `client-${++client}`;

describe('createAuthFetch', () => {
  it('makes no upstream call for the 11th refresh of a client within 5 minutes', async () => {
    const who = key();
    for (let i = 0; i < 10; i++) expect((await createAuthFetch(who)(REFRESH)).status).toBe(200);
    upstream.mockClear();
    const limited = createAuthFetch(who);

    const response = await limited(REFRESH);

    expect(response.status).toBe(429);
    expect(await response.json()).toHaveProperty('code', 'over_request_rate_limit');
    expect(upstream).not.toHaveBeenCalled();
    expect(limited.refreshFailed()).toBe(true);
    expect((await createAuthFetch(key())(REFRESH)).status).toBe(200);
  });

  it.each([
    `${BASE}/auth/v1/token?grant_type=password`,
    `${BASE}/auth/v1/.well-known/jwks.json`,
    `${BASE}/rest/v1/jobs`,
  ])('passes %s through, without a limit', async (url) => {
    const authFetch = createAuthFetch(key());
    const init = { method: 'POST' };

    for (let i = 0; i < 12; i++) expect((await authFetch(url, init)).status).toBe(200);

    expect(upstream).toHaveBeenCalledTimes(12);
    expect(upstream).toHaveBeenLastCalledWith(url, init);
  });

  it.each([429, 500, 503])('reports a refresh answered with %i as unavailable', async (status) => {
    upstream.mockResolvedValue(new Response('<html>', { status }));
    const authFetch = createAuthFetch(key());

    expect((await authFetch(REFRESH)).status).toBe(429);
    expect(authFetch.refreshFailed()).toBe(true);
  });

  it('leaves a refused refresh token as the answer it is', async () => {
    upstream.mockResolvedValue(Response.json({ code: 'refresh_token_not_found' }, { status: 400 }));
    const authFetch = createAuthFetch(key());

    expect((await authFetch(REFRESH)).status).toBe(400);
    expect(authFetch.refreshFailed()).toBe(false);
  });

  it('forgets an earlier failure once a token is granted', async () => {
    upstream.mockRejectedValueOnce(new TypeError('fetch failed'));
    const authFetch = createAuthFetch(key());
    await authFetch(REFRESH);

    await authFetch(`${BASE}/auth/v1/token?grant_type=password`);

    expect(authFetch.refreshFailed()).toBe(false);
  });

  it('aborts a silent request at the time limit and then fails fast', async () => {
    upstream.mockImplementation(hang);
    const authFetch = createAuthFetch(key(), { timeoutMs: 50 });

    expect((await authFetch(REFRESH)).status).toBe(429);
    expect(upstream.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect((await authFetch(REFRESH)).status).toBe(429);
    await expect(authFetch(`${BASE}/auth/v1/user`)).rejects.toThrow();
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it('aborts a response whose body never ends', async () => {
    upstream.mockImplementation(async (_input, init) => {
      const body = new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
        },
      });
      return new Response(body);
    });
    const authFetch = createAuthFetch(key(), { timeoutMs: 50 });

    expect((await authFetch(REFRESH)).status).toBe(429);
    expect(authFetch.refreshFailed()).toBe(true);
  });

  it('keeps the signal of the caller', async () => {
    upstream.mockImplementation(hang);
    const caller = new AbortController();
    const pending = createAuthFetch(key(), { timeoutMs: 5000 })(`${BASE}/auth/v1/user`, {
      signal: caller.signal,
    });

    caller.abort(new Error('caller gave up'));

    await expect(pending).rejects.toThrow('caller gave up');
  });

  it('sends no refresh at all when refreshing is off', async () => {
    const who = key();
    const authFetch = createAuthFetch(who, { refresh: false });

    for (let i = 0; i < 12; i++) expect((await authFetch(REFRESH)).status).toBe(429);

    expect(authFetch.refreshFailed()).toBe(true);
    expect(upstream).not.toHaveBeenCalled();
    // None of those was counted against the visitor.
    expect((await createAuthFetch(who)(REFRESH)).status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it.each([`${BASE}/auth/v1/token?grant_type=password`, `${BASE}/auth/v1/logout?scope=local`])(
    'puts no time limit on %s, even after a silent refresh',
    async (url) => {
      upstream.mockImplementationOnce(hang);
      const authFetch = createAuthFetch(key(), { timeoutMs: 50 });
      await authFetch(REFRESH);

      expect((await authFetch(url, { method: 'POST' })).status).toBe(200);
      expect(upstream.mock.calls.at(-1)?.[1]?.signal).toBeUndefined();
    },
  );

  it('sets no time limit unless asked for one', async () => {
    const authFetch = createAuthFetch(key());

    await authFetch(REFRESH);

    expect(upstream.mock.calls[0]?.[1]?.signal).toBeUndefined();
  });
});
