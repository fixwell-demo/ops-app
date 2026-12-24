import type Stripe from 'stripe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkoutSession, forgetCheckoutSession } from './checkout';

const PAGE = 'https://checkout.stripe.com/c/pay/cs_test_1';
const create = vi.fn();
const retrieve = vi.fn();
const stripe = { checkout: { sessions: { create, retrieve } } } as unknown as Stripe;
const config = { secretKey: 'unused', appUrl: 'http://localhost:3100' };

let logged: ReturnType<typeof vi.spyOn>;
let number = 0;
let deposit: Parameters<typeof checkoutSession>[2];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  // What a repeated key answers with: the session as it was when it was made.
  create.mockReset().mockResolvedValue({ id: 'cs_test_1', status: 'open', url: PAGE });
  retrieve.mockReset().mockResolvedValue({ id: 'cs_test_1', status: 'open', url: PAGE });
  deposit = {
    id: `deposit-${(number += 1)}`,
    job_id: 'job-1',
    amount_minor: 15000,
    fee_minor: 1500,
    currency: 'eur',
    stripe_account_id: 'acct_Test1',
    created_at: new Date().toISOString(),
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const ask = () => checkoutSession(stripe, config, deposit);

describe('checkoutSession', () => {
  it('makes the call of the request again, and asks how the session is now', async () => {
    retrieve.mockResolvedValue({ id: 'cs_test_1', status: 'expired', url: null });

    expect(await ask()).toEqual({
      kind: 'session',
      session: { id: 'cs_test_1', status: 'expired', url: null },
    });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ mode: 'payment' }), {
      idempotencyKey: `deposit:${deposit.id}:checkout`,
    });
    expect(retrieve).toHaveBeenCalledWith('cs_test_1');
  });

  it('remembers the answer for half a minute', async () => {
    await ask();
    vi.advanceTimersByTime(29_000);
    await ask();
    expect(create).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2_000);
    await ask();
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('asks again after being told to forget', async () => {
    await ask();
    forgetCheckoutSession(deposit.id);
    await ask();

    expect(create).toHaveBeenCalledTimes(2);
  });

  it('gives no link that is not the payment page', async () => {
    retrieve.mockResolvedValue({ id: 'cs_test_1', status: 'open', url: 'https://evil.example' });

    expect(await ask()).toMatchObject({ kind: 'session', session: { url: null } });
  });

  const failure = (type: string) => Object.assign(new Error('secret detail'), { type });

  it.each([
    ['a connection error', failure('StripeConnectionError')],
    ['a timeout', Object.assign(new Error('secret detail'), { name: 'TimeoutError' })],
    ['a server error', failure('StripeAPIError')],
    ['a key reused with other parameters', failure('StripeIdempotencyError')],
    ['a rate limit', failure('StripeRateLimitError')],
  ])('does not know after %s, and logs no message', async (_name, error) => {
    create.mockRejectedValue(error);

    expect(await ask()).toEqual({ kind: 'unanswered' });
    expect(String(logged.mock.calls)).not.toContain('secret detail');
  });

  it('knows that there is no session when Stripe refuses to make one', async () => {
    create.mockRejectedValue(failure('StripeInvalidRequestError'));

    expect(await ask()).toEqual({ kind: 'refused' });
  });

  // The session was made, so a refusal to read it says nothing about whether it can be paid.
  it('does not know when the session that was made cannot be read', async () => {
    retrieve.mockRejectedValue(failure('StripeInvalidRequestError'));

    expect(await ask()).toEqual({ kind: 'unanswered' });
  });

  it('makes no call for a deposit of 23 hours or more', async () => {
    deposit.created_at = new Date(Date.now() - 23 * 3_600_000).toISOString();

    expect(await ask()).toEqual({ kind: 'stale' });
    expect(create).not.toHaveBeenCalled();
    expect(retrieve).not.toHaveBeenCalled();
  });
});
