import { describe, expect, it, vi } from 'vitest';
import type { Database } from '../../../src/lib/database.types';
import { createRefusedLimiter } from '../_shared/refused-limiter.ts';
import { createHandler, type ApplyArgs, type HandlerDeps } from './handler.ts';

const SECRET = 'platform-test-value';
const CONNECT_SECRET = 'connect-test-value';
const NOW_MS = 1_800_000_000_000;

const EVENT = {
  id: 'evt_test_1',
  type: 'checkout.session.completed',
  livemode: false,
  data: { object: { id: 'cs_test_1', customer_email: 'avery@example.com' } },
};

// Signed by whoever knows the secret: the header here simply is the secret.
const fakeVerify: HandlerDeps['verify'] = async (rawBody, header, secret) => {
  if (header !== secret) throw new Error('bad signature, quoting acct_Secret');
  return JSON.parse(new TextDecoder().decode(rawBody));
};

function setup(over: Partial<HandlerDeps> = {}) {
  const verify = vi.fn<HandlerDeps['verify']>(fakeVerify);
  const applyEvent = vi.fn<HandlerDeps['applyEvent']>(async () => ({
    data: 'applied',
    error: null,
  }));
  const deliver = vi.fn<HandlerDeps['deliver']>();
  const log = vi.fn<HandlerDeps['log']>();
  const handler = createHandler({
    config: { ok: true, secrets: [SECRET, CONNECT_SECRET] },
    verify,
    applyEvent,
    deliver,
    log,
    limiter: createRefusedLimiter({ limit: 3, now: () => NOW_MS }),
    now: () => NOW_MS,
    ...over,
  });
  return { handler, verify, applyEvent, deliver, log };
}

type Options = {
  method?: string;
  body?: string | ReadableStream<Uint8Array>;
  signature?: string | null;
  headers?: Record<string, string>;
};

function request({
  method = 'POST',
  body = JSON.stringify(EVENT),
  signature = SECRET,
  headers,
}: Options = {}) {
  return new Request('https://example.invalid/functions/v1/stripe-webhook', {
    method,
    headers: { ...(signature === null ? {} : { 'stripe-signature': signature }), ...headers },
    ...(method === 'GET' ? {} : { body, duplex: 'half' }),
  } as RequestInit);
}

const answer = async (response: Response) => [response.status, await response.json()];
const UNVERIFIED = [400, { error: 'invalid_signature' }];
const BIG = 'x'.repeat(64 * 1024 + 1);

describe('a verified event', () => {
  it('reaches the database once, with what the event says and nothing else', async () => {
    const { handler, applyEvent } = setup();

    const response = await handler(request());

    expect(await answer(response)).toEqual([200, { received: true, outcome: 'applied' }]);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(applyEvent.mock.calls).toEqual([
      [
        {
          p_event_id: 'evt_test_1',
          p_type: 'checkout.session.completed',
          p_account: null,
          p_livemode: false,
          p_object: EVENT.data.object,
        },
      ],
    ]);
  });

  it('passes the arguments the database function takes', async () => {
    const { handler, applyEvent } = setup();
    await handler(request());

    type Args = Database['public']['Functions']['apply_stripe_event']['Args'];
    const names: Record<keyof Args, true> = {
      p_account: true,
      p_event_id: true,
      p_livemode: true,
      p_object: true,
      p_type: true,
    };
    const passed: ApplyArgs = applyEvent.mock.calls[0][0];
    expect(Object.keys(passed).sort()).toEqual(Object.keys(names).sort());
  });

  it('of a connected account, signed with the Connect secret, carries its account', async () => {
    const { handler, applyEvent } = setup();
    const body = JSON.stringify({ ...EVENT, account: 'acct_Test1' });

    const response = await handler(request({ body, signature: CONNECT_SECRET }));

    expect(response.status).toBe(200);
    expect(applyEvent.mock.calls[0][0].p_account).toBe('acct_Test1');
  });

  it.each(['applied', 'duplicate', 'ignored', 'mismatch', 'out_of_order'])(
    'with the outcome %s is answered 200, so that Stripe does not retry',
    async (outcome) => {
      const applyEvent = vi.fn(async () => ({ data: outcome, error: null }));
      const { handler, deliver, log } = setup({ applyEvent });

      expect(await answer(await handler(request()))).toEqual([200, { received: true, outcome }]);
      // Whatever became of this one, a delivery that failed earlier gets its next try.
      expect(deliver).toHaveBeenCalledTimes(1);
      const level = ['mismatch', 'out_of_order'].includes(outcome) ? 'warn' : 'info';
      expect(log.mock.calls).toEqual([
        [
          {
            level,
            event: 'evt_test_1',
            type: 'checkout.session.completed',
            outcome,
            status: 200,
            ms: 0,
          },
        ],
      ]);
    },
  );

  it.each([
    ['answers with an error', async () => ({ data: null, error: { code: 'XX000' } })],
    [
      'throws',
      async () => {
        throw new Error('quoting avery@example.com');
      },
    ],
    ['answers with nothing', async () => ({ data: null, error: null })],
  ])('is asked for again when the database %s', async (_name, applyEvent) => {
    const { handler, deliver, log } = setup({ applyEvent });

    expect(await answer(await handler(request()))).toEqual([503, { error: 'unavailable' }]);
    expect(deliver).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain('avery');
  });

  it('is answered the same when the delivery cannot be started', async () => {
    const deliver = () => {
      throw new Error('no runtime');
    };
    const { handler, log } = setup({ deliver });

    expect((await handler(request())).status).toBe(200);
    expect(log.mock.calls[0][0]).toMatchObject({ level: 'warn', code: 'delivery_not_started' });
  });

  it('is never turned away for what others sent', async () => {
    const { handler } = setup();
    for (let call = 0; call < 10; call += 1) await handler(request({ signature: 'wrong' }));

    expect((await handler(request())).status).toBe(200);
  });

  it('of another shape than an event is refused and reaches no database', async () => {
    const { handler, applyEvent } = setup();

    const response = await handler(request({ body: JSON.stringify({ id: 'evt_test_1' }) }));

    expect(await answer(response)).toEqual([400, { error: 'invalid_event' }]);
    expect(applyEvent).not.toHaveBeenCalled();
  });
});

describe('the order of the checks', () => {
  it.each(['GET', 'PUT', 'DELETE'])('refuses %s before anything', async (method) => {
    const { handler, verify } = setup();

    expect(await answer(await handler(request({ method })))).toEqual([
      405,
      { error: 'method_not_allowed' },
    ]);
    expect(verify).not.toHaveBeenCalled();
  });

  it.each([
    ['a body over 64 KiB', { body: BIG, signature: 'wrong' }],
    ['a declared length over it', { headers: { 'content-length': '70000' }, signature: 'wrong' }],
    [
      'a stream over it',
      {
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(40_000));
            controller.enqueue(new Uint8Array(40_000));
            controller.close();
          },
        }),
        signature: null,
      },
    ],
  ])('answers 413 to %s without verifying it', async (_name, options) => {
    const { handler, verify } = setup();

    expect(await answer(await handler(request(options)))).toEqual([
      413,
      { error: 'payload_too_large' },
    ]);
    expect(verify).not.toHaveBeenCalled();
  });

  it('takes a body of exactly 64 KiB', async () => {
    const { handler } = setup();
    const empty = JSON.stringify({ ...EVENT, pad: '' });
    const body = JSON.stringify({ ...EVENT, pad: 'x'.repeat(64 * 1024 - empty.length) });

    expect((await handler(request({ body }))).status).toBe(200);
  });

  it.each([null, 'wrong'])('never passes a signature of %s to the database', async (signature) => {
    const { handler, applyEvent, deliver, log } = setup();

    expect(await answer(await handler(request({ signature })))).toEqual(UNVERIFIED);
    expect(applyEvent).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
    expect(log.mock.calls).toEqual([
      [{ level: 'info', outcome: 'invalid_signature', status: 400, ms: 0 }],
    ]);
  });

  it('slows down a caller that keeps failing verification', async () => {
    const { handler } = setup();
    const statuses = [];
    for (let call = 0; call < 5; call += 1) {
      statuses.push((await handler(request({ signature: 'wrong' }))).status);
    }

    expect(statuses).toEqual([400, 400, 400, 429, 429]);
  });

  it('says which variable is missing, and verifies nothing without it', async () => {
    const { handler, verify, applyEvent, log } = setup({
      config: { ok: false, missing: 'STRIPE_WEBHOOK_SECRET' },
    });

    expect(await answer(await handler(request()))).toEqual([503, { error: 'unavailable' }]);
    expect(verify).not.toHaveBeenCalled();
    expect(applyEvent).not.toHaveBeenCalled();
    expect(log.mock.calls[0][0]).toMatchObject({
      level: 'warn',
      outcome: 'not_configured',
      missing: 'STRIPE_WEBHOOK_SECRET',
    });
  });

  it('echoes and logs nothing of a request', async () => {
    const { handler, log } = setup();
    const response = await handler(request({ signature: 'wrong' }));

    const seen = (await response.text()) + JSON.stringify(log.mock.calls);
    expect(seen).not.toMatch(/avery|evt_test|cs_test|acct_|wrong/);
  });
});
