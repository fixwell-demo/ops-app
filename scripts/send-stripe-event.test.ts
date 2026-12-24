import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createRefusedLimiter } from '../supabase/functions/_shared/refused-limiter.ts';
import { createHandler, type HandlerDeps } from '../supabase/functions/stripe-webhook/handler.ts';
import { verifyStripeSignature } from '../supabase/functions/stripe-webhook/verify.ts';
import { buildEvent, buildRequest, EVENT_TYPES, readOptions } from './send-stripe-event.mjs';

const secret = ['whsec', 'sendertest'].join('_');
const DEPOSIT = '11111111-7777-4000-8000-000000000001';
const ROW = {
  id: DEPOSIT,
  job_id: '11111111-2222-4000-8000-000000000001',
  amount_minor: 15050,
  fee_minor: 1505,
  currency: 'eur',
  stripe_account_id: 'acct_Test1',
  payout_epoch: 3,
  stripe_payment_intent_id: null as string | null,
};

const fixture = (type: string) =>
  JSON.parse(readFileSync(new URL(`../fixtures/stripe/${type}.json`, import.meta.url), 'utf8'));

const build = (type: string, over: object = {}) =>
  buildEvent({ fixture: fixture(type), deposit: ROW, ...over });

describe('readOptions', () => {
  it('reads as the Fixwell manager and posts to the local function by default', () => {
    expect(readOptions(['--type', 'payout.paid', '--deposit', DEPOSIT])).toEqual({
      type: 'payout.paid',
      deposit: DEPOSIT,
      as: 'fixwell.manager',
      url: 'http://127.0.0.1:54321/functions/v1/stripe-webhook',
      badSignature: false,
      stale: false,
      repeat: 1,
      overrides: [],
      account: undefined,
    });
  });

  it('reads every flag', () => {
    const argv = [
      ...['--type', 'charge.refunded', '--deposit', DEPOSIT, '--as', 'harbourline.manager'],
      ...['--url', 'http://x', '--bad-signature', '--stale', '--repeat', '3'],
      ...['--override', 'amount=1', '--override', 'metadata.deposit_id=a=b', '--account', ''],
    ];

    expect(readOptions(argv)).toMatchObject({
      as: 'harbourline.manager',
      url: 'http://x',
      badSignature: true,
      stale: true,
      repeat: 3,
      overrides: [
        ['amount', '1'],
        ['metadata.deposit_id', 'a=b'],
      ],
      account: '',
    });
  });

  it.each([
    [[]],
    [['--type', 'payout.paid']],
    [['--type', '../../.env', '--deposit', DEPOSIT]],
    [['--type', 'payout.paid', '--deposit', 'not-an-id']],
    [['--type', 'payout.paid', '--deposit', DEPOSIT, '--repeat', '0']],
    [['--type', 'payout.paid', '--deposit', DEPOSIT, '--override', 'amount']],
    [['--type', 'payout.paid', '--deposit', DEPOSIT, '--as', 'somebody@example.org']],
  ])('refuses %j', (argv) => {
    expect(() => readOptions(argv)).toThrow();
  });
});

describe('buildEvent', () => {
  it.each(EVENT_TYPES)('makes a %s event in test mode with an id of its own', (type) => {
    const first = build(type);

    expect(first).toMatchObject({ object: 'event', type, livemode: false });
    expect(first.id).toMatch(/^evt_[A-Za-z0-9]+$/);
    expect(build(type).id).not.toBe(first.id);
  });

  it.each(EVENT_TYPES.filter((type) => type.startsWith('checkout.')))(
    'fills the session of %s from the deposit, as an event of the platform',
    (type) => {
      const event = build(type);

      expect(event).not.toHaveProperty('account');
      expect(event.data.object).toMatchObject({
        client_reference_id: DEPOSIT,
        metadata: { deposit_id: DEPOSIT },
        amount_total: 15050,
        currency: 'eur',
      });
      expect(event.data.object.id).toMatch(/^cs_test_[A-Za-z0-9]+$/);
      expect(event.data.object.payment_intent).toMatch(/^pi_[A-Za-z0-9]+$/);
    },
  );

  it.each(EVENT_TYPES.filter((type) => type.startsWith('payout.')))(
    'fills the payout of %s: the amount less the fee, the epoch and the account',
    (type) => {
      const event = build(type);

      expect(event.account).toBe('acct_Test1');
      expect(event.data.object).toMatchObject({
        amount: 13545,
        currency: 'eur',
        metadata: { deposit_id: DEPOSIT, payout_epoch: '3' },
      });
      expect(event.data.object.id).toMatch(/^po_[A-Za-z0-9]+$/);
    },
  );

  it('refunds the stored PaymentIntent of the deposit in full', () => {
    const deposit = { ...ROW, stripe_payment_intent_id: 'pi_Stored1' };

    expect(build('charge.refunded', { deposit }).data.object).toMatchObject({
      payment_intent: 'pi_Stored1',
      amount: 15050,
      amount_refunded: 15050,
      refunded: true,
      metadata: { deposit_id: DEPOSIT },
    });
  });

  it('overrides fields of the object, keeping text as text', () => {
    const overrides = [
      ['amount', '1'],
      ['metadata.payout_epoch', '9'],
      ['extra.flag', 'true'],
    ];

    expect(build('payout.paid', { overrides }).data.object).toMatchObject({
      amount: 1,
      metadata: { payout_epoch: '9' },
      extra: { flag: true },
    });
  });

  it('sets or blanks the connected account', () => {
    expect(build('payout.paid', { account: 'acct_Other' }).account).toBe('acct_Other');
    expect(build('payout.paid', { account: '' })).not.toHaveProperty('account');
    expect(build('checkout.session.completed', { account: 'acct_Other' }).account).toBe(
      'acct_Other',
    );
  });
});

describe('buildRequest', () => {
  const event = build('checkout.session.completed');
  const verified = (request: ReturnType<typeof buildRequest>) =>
    verifyStripeSignature(
      new TextEncoder().encode(request.body),
      request.headers['Stripe-Signature'],
      secret,
    );

  it('signs as the webhook verifies', async () => {
    expect(await verified(buildRequest({ event, secret }))).toEqual(event);
  });

  it.each([{ badSignature: true }, { stale: true }])('is refused with %o', async (flag) => {
    await expect(verified(buildRequest({ event, secret, ...flag }))).rejects.toThrow();
  });

  it.each(EVENT_TYPES)('%s reaches the database function through the handler', async (type) => {
    const applyEvent = vi.fn<HandlerDeps['applyEvent']>(async () => ({
      data: 'applied',
      error: null,
    }));
    const handler = createHandler({
      config: { ok: true, secrets: [secret] },
      verify: verifyStripeSignature,
      applyEvent,
      deliver: () => {},
      limiter: createRefusedLimiter(),
      log: () => {},
      now: Date.now,
    });
    const sent = build(type);

    const response = await handler(
      new Request('http://localhost/x', {
        method: 'POST',
        ...buildRequest({ event: sent, secret }),
      }),
    );

    expect(response.status).toBe(200);
    expect(applyEvent.mock.calls[0][0]).toMatchObject({
      p_event_id: sent.id,
      p_type: type,
      p_object: sent.data.object,
    });
  });
});
