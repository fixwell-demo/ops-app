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
    created_at: '2027-01-01T10:00:00+00:00',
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

    expect(await ask()).toEqual({ id: 'cs_test_1', status: 'expired', url: null });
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

    expect(await ask()).toMatchObject({ url: null });
  });

  it('is null when Stripe does not answer, logs no message and asks again', async () => {
    create.mockRejectedValue(
      Object.assign(new Error('secret detail'), { type: 'StripeConnectionError' }),
    );

    expect(await ask()).toBeNull();
    expect(await ask()).toBeNull();
    expect(create).toHaveBeenCalledTimes(2);
    expect(String(logged.mock.calls)).not.toContain('secret detail');
    expect(String(logged.mock.calls)).toContain('StripeConnectionError');
  });
});
