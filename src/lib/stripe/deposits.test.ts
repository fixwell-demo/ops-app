import { describe, expect, it, vi } from 'vitest';
import {
  checkoutKey,
  checkoutSessionParams,
  closableAt,
  feeFor,
  isStale,
  isAllowedAmount,
  parseAmount,
  payoutKey,
  payoutParams,
  safeCheckoutUrl,
} from './deposits';

const DEPOSIT = '11111111-7777-4000-8000-000000000001';
const JOB = 'a1b2c3d4-2222-4000-8000-0000abcdef12';

describe('parseAmount', () => {
  it.each([
    ['150', 15000],
    ['150.5', 15050],
    ['150,50', 15050],
    [' 5 ', 500],
    ['0.05', 5],
    ['500.00', 50000],
    ['4.99', 499],
    ['500.01', 50001],
  ])('reads "%s" as %i minor units', (text, minor) => {
    expect(parseAmount(text)).toBe(minor);
  });

  it.each([
    '',
    '1.234',
    '-5',
    '+5',
    'abc',
    '5 0',
    '1,000.00',
    '1.000,5',
    '.5',
    '5.',
    '1e3',
    '0x10',
  ])('refuses "%s"', (text) => {
    expect(parseAmount(text)).toBeNull();
  });

  it.each([
    [499, false],
    [500, true],
    [50000, true],
    [50001, false],
    [500.5, false],
  ])('%s minor units allowed: %s', (minor, allowed) => {
    expect(isAllowedAmount(minor)).toBe(allowed);
  });
});

describe('feeFor', () => {
  it.each([
    [500, 50],
    [999, 99],
    [15050, 1505],
    [50000, 5000],
  ])('takes a tenth of %i, rounded down', (amount, fee) => {
    expect(feeFor(amount)).toBe(fee);
  });
});

const ROW = {
  id: DEPOSIT,
  job_id: JOB,
  amount_minor: 15050,
  fee_minor: 1505,
  currency: 'eur',
  stripe_account_id: 'acct_Test123',
  created_at: '2027-01-01T10:00:00.900123+00:00',
};

describe('checkoutSessionParams', () => {
  it('is a destination charge with the parameter names of the Stripe API', () => {
    expect(checkoutSessionParams(ROW, 'https://app.example.com')).toEqual({
      mode: 'payment',
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'eur',
            unit_amount: 15050,
            product_data: { name: 'Deposit for job abcdef12' },
          },
        },
      ],
      payment_intent_data: {
        transfer_data: { destination: 'acct_Test123' },
        application_fee_amount: 1505,
        metadata: { deposit_id: DEPOSIT },
      },
      // Delayed methods would let a deposit be closed while a payment is in flight.
      allowed_payment_method_types: ['card'],
      adaptive_pricing: { enabled: false },
      client_reference_id: DEPOSIT,
      metadata: { deposit_id: DEPOSIT },
      success_url: 'https://app.example.com/pay/thanks',
      cancel_url: 'https://app.example.com/pay/cancelled',
    });
  });

  it('is the same at any later time, as a repeated call requires', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const first = checkoutSessionParams(ROW, 'https://app.example.com');
    vi.advanceTimersByTime(3_600_000);

    expect(checkoutSessionParams(ROW, 'https://app.example.com')).toEqual(first);
    vi.useRealTimers();
  });
});

describe('the age of a deposit', () => {
  const created = '2027-01-01T10:00:00+00:00';
  const at = (hours: number, ms = 0) => Date.parse(created) + hours * 3_600_000 + ms;

  it('is too old for a session from 23 hours on: Stripe may have dropped the key', () => {
    expect(isStale(created, at(23, -1))).toBe(false);
    expect(isStale(created, at(23))).toBe(true);
    expect(isStale(created, at(48))).toBe(true);
  });

  it('can be closed 24 hours and 5 minutes after the request, as the database says', () => {
    expect(closableAt(created).toISOString()).toBe('2027-01-02T10:05:00.000Z');
  });
});

describe('payoutParams', () => {
  it('pays out the amount without the fee, stamped with the deposit and the epoch', () => {
    expect(payoutParams(ROW, 2)).toEqual({
      amount: 13545,
      currency: 'eur',
      metadata: { deposit_id: DEPOSIT, payout_epoch: '2' },
    });
  });
});

describe('idempotency keys', () => {
  it('has one checkout key per deposit and one payout key per epoch', () => {
    expect(checkoutKey(DEPOSIT)).toBe(`deposit:${DEPOSIT}:checkout`);
    expect(payoutKey(DEPOSIT, 1)).toBe(`deposit:${DEPOSIT}:payout:1`);
    expect(payoutKey(DEPOSIT, 2)).toBe(`deposit:${DEPOSIT}:payout:2`);
  });
});

describe('safeCheckoutUrl', () => {
  const mock = { host: '127.0.0.1', port: 12111, protocol: 'http' as const };

  it('takes the hosted payment page, fragment and all', () => {
    const url = 'https://checkout.stripe.com/c/pay/cs_test_a1#frag';

    expect(safeCheckoutUrl(url)).toBe(url);
  });

  it.each([
    null,
    undefined,
    '',
    'not a url',
    'http://checkout.stripe.com/c/pay/x',
    'https://checkout.stripe.com.evil.example/x',
    'https://evil.example/checkout.stripe.com',
    'https://checkout.stripe.com@evil.example/x',
    'https://user@checkout.stripe.com/x',
    'https://checkout.stripe.com:8443/x',
    'javascript:alert(1)',
    'http://127.0.0.1:12111/pay/x',
  ])('refuses %s', (url) => {
    expect(safeCheckoutUrl(url)).toBeNull();
  });

  it('takes the address of a configured mock, and no other port of it', () => {
    expect(safeCheckoutUrl('http://127.0.0.1:12111/pay/x', mock)).toBe(
      'http://127.0.0.1:12111/pay/x',
    );
    expect(safeCheckoutUrl('http://127.0.0.1:9999/pay/x', mock)).toBeNull();
  });

  it('takes a mock at an IPv6 loopback address', () => {
    const url = 'http://[::1]:12111/pay/x';

    expect(safeCheckoutUrl(url, { host: '::1', port: 12111, protocol: 'http' })).toBe(url);
  });
});
