import { afterEach, describe, expect, it, vi } from 'vitest';
import { verifySignature } from '../_shared/signature.ts';
import { createDelivery, type DeliveryDeps } from './outbound.ts';

const SECRET = 'outbound-test-value';
const URL_ = 'https://automation.example.com/hooks/deposit-paid';
const NOW_MS = 1_800_000_000_000;
const EVENT = {
  id: '0f0e0d0c-0000-4000-8000-000000000001',
  type: 'deposit.paid',
  payload: { id: '0f0e0d0c-0000-4000-8000-000000000001', data: { customer: 'R*** S***' } },
};

afterEach(() => {
  vi.restoreAllMocks();
});

function setup(over: Partial<DeliveryDeps> = {}) {
  const claim = vi.fn<DeliveryDeps['claim']>(async () => ({ data: [EVENT], error: null }));
  const finish = vi.fn<DeliveryDeps['finish']>(async () => ({ error: null }));
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('ok', { status: 200 }));
  const log = vi.fn<DeliveryDeps['log']>();
  let deliveries = 0;
  const deliver = createDelivery({
    url: URL_,
    secret: SECRET,
    claim,
    finish,
    fetch,
    log,
    now: () => NOW_MS,
    newId: () => `delivery-${(deliveries += 1)}`,
    ...over,
  });
  return { deliver, claim, finish, fetch, log };
}

describe('delivery of the outbound events', () => {
  it('posts each claimed payload, signed, and records it as delivered', async () => {
    const { deliver, claim, finish, fetch } = setup();

    await deliver();

    expect(claim).toHaveBeenCalledWith(5);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(URL_);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
    const headers = new Headers(init?.headers);
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('x-fixwell-event')).toBe('deposit.paid');
    expect(headers.get('x-fixwell-delivery')).toBe('delivery-1');
    expect(headers.get('x-fixwell-timestamp')).toBe(String(NOW_MS / 1000));
    expect(init?.body).toBeInstanceOf(Uint8Array);
    const rawBody = init?.body as Uint8Array;
    expect(JSON.parse(new TextDecoder().decode(rawBody))).toEqual(EVENT.payload);
    expect(
      await verifySignature({
        secret: SECRET,
        timestamp: headers.get('x-fixwell-timestamp'),
        signature: headers.get('x-fixwell-signature'),
        rawBody,
        nowSeconds: NOW_MS / 1000,
      }),
    ).toEqual({ ok: true });
    expect(finish.mock.calls).toEqual([[{ p_id: EVENT.id, p_delivered: true }]]);
  });

  it.each([301, 302, 400, 500])('records an answer of %s, never its body', async (status) => {
    const fetch = vi.fn(async () => new Response('quoting a secret', { status }));
    const { deliver, finish, log } = setup({ fetch });

    await deliver();

    expect(finish).toHaveBeenCalledWith({
      p_id: EVENT.id,
      p_delivered: false,
      p_error: `HTTP ${status}`,
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
  });

  it('gives up on a receiver that does not answer in time', async () => {
    const fetch: typeof globalThis.fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    const { deliver, finish } = setup({ fetch, timeoutMs: 10 });

    await deliver();

    expect(finish).toHaveBeenCalledWith({
      p_id: EVENT.id,
      p_delivered: false,
      p_error: 'TimeoutError',
    });
  });

  it.each([{ url: undefined }, { secret: undefined }])('claims nothing with %o', async (over) => {
    const { deliver, claim, fetch } = setup(over);

    await deliver();

    expect(claim).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    'http://automation.example.com/hook',
    'http://10.0.0.5/hook',
    'http://localhost.example.com/hook',
    'ftp://localhost/hook',
    'https://user:pass@automation.example.com/hook',
    'not a url',
  ])('refuses the receiver %s: nothing is claimed or sent', async (url) => {
    const { deliver, claim, fetch, log } = setup({ url });

    await deliver();

    expect(claim).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith({ level: 'warn', outcome: 'receiver_url_refused' });
  });

  it.each(['http://localhost:5678/h', 'http://127.0.0.1:5678/h', 'http://[::1]:5678/h'])(
    'allows http for the local receiver %s',
    async (url) => {
      const { deliver, fetch } = setup({ url });

      await deliver();

      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it('goes on with the next event after a failure, and never rejects', async () => {
    const two = [EVENT, { ...EVENT, id: 'second' }];
    const claim = vi.fn(async () => ({ data: two, error: null }));
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValueOnce(new TypeError('getaddrinfo quoting the address'))
      .mockResolvedValue(new Response(null, { status: 204 }));
    const finish = vi
      .fn<DeliveryDeps['finish']>()
      .mockRejectedValueOnce(new Error('database away'))
      .mockResolvedValue({ error: null });
    const { deliver, log } = setup({ claim, fetch, finish });

    await expect(deliver()).resolves.toBeUndefined();

    expect(finish).toHaveBeenCalledTimes(2);
    expect(finish.mock.calls[0][0]).toMatchObject({ p_delivered: false, p_error: 'TypeError' });
    expect(finish.mock.calls[1][0]).toMatchObject({ p_id: 'second', p_delivered: true });
    expect(log).toHaveBeenLastCalledWith({
      level: 'warn',
      outcome: 'outbound',
      delivered: 1,
      failed: 1,
      unrecorded: 1,
    });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/getaddrinfo|R\*\*\*|example\.com/);
  });

  it.each([
    [async () => ({ data: null, error: { code: '42501' } })],
    [
      async () => {
        throw new Error('database away');
      },
    ],
  ])('logs a claim that failed', async (claim) => {
    const { deliver, fetch, log } = setup({ claim });

    await expect(deliver()).resolves.toBeUndefined();

    expect(fetch).not.toHaveBeenCalled();
    expect(log.mock.calls[0][0]).toMatchObject({ level: 'warn', outcome: 'claim_failed' });
  });

  it('says nothing when nothing waits', async () => {
    const { deliver, log } = setup({ claim: async () => ({ data: [], error: null }) });

    await deliver();

    expect(log).not.toHaveBeenCalled();
  });
});
