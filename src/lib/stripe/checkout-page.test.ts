import type Stripe from 'stripe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkoutPage, forgetCheckoutPage } from './checkout-page';

const URL_ = 'https://checkout.stripe.com/c/pay/cs_test_1';
const retrieve = vi.fn();
const stripe = { checkout: { sessions: { retrieve } } } as unknown as Stripe;
let logged: ReturnType<typeof vi.spyOn>;
let session = 0;
let id: string;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  retrieve.mockReset().mockResolvedValue({ status: 'open', url: URL_ });
  id = `cs_test_${(session += 1)}`;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('checkoutPage', () => {
  it('asks Stripe once for half a minute', async () => {
    expect(await checkoutPage(stripe, id)).toEqual({ status: 'open', url: URL_ });
    vi.advanceTimersByTime(29_000);
    await checkoutPage(stripe, id);
    expect(retrieve).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2_000);
    await checkoutPage(stripe, id);
    expect(retrieve).toHaveBeenCalledTimes(2);
    expect(retrieve).toHaveBeenCalledWith(id);
  });

  it('asks again after being told to forget', async () => {
    await checkoutPage(stripe, id);
    forgetCheckoutPage(id);
    await checkoutPage(stripe, id);

    expect(retrieve).toHaveBeenCalledTimes(2);
  });

  it('gives no link that is not the payment page', async () => {
    retrieve.mockResolvedValue({ status: 'open', url: 'https://evil.example/pay' });

    expect(await checkoutPage(stripe, id)).toEqual({ status: 'open', url: null });
  });

  it('gives nothing when Stripe does not answer, logs no message and asks again', async () => {
    retrieve.mockRejectedValue(
      Object.assign(new Error('secret detail'), { type: 'StripeConnectionError' }),
    );

    expect(await checkoutPage(stripe, id)).toEqual({ status: null, url: null });
    await checkoutPage(stripe, id);
    expect(retrieve).toHaveBeenCalledTimes(2);
    expect(String(logged.mock.calls)).not.toContain('secret detail');
    expect(String(logged.mock.calls)).toContain('StripeConnectionError');
  });
});
