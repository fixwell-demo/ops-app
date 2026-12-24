import { describe, expect, it } from 'vitest';
import {
  checkoutKey,
  checkoutSessionParams,
  feeFor,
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

describe('checkoutSessionParams', () => {
  it('is a destination charge with the parameter names of the Stripe API', () => {
    const now = Date.parse('2027-01-01T10:00:00.900Z');

    expect(
      checkoutSessionParams({
        depositId: DEPOSIT,
        jobId: JOB,
        amountMinor: 15050,
        feeMinor: 1505,
        currency: 'eur',
        destination: 'acct_Test123',
        appUrl: 'https://app.example.com',
        now,
      }),
    ).toEqual({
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
      },
      client_reference_id: DEPOSIT,
      metadata: { deposit_id: DEPOSIT },
      success_url: `https://app.example.com/jobs/${JOB}?deposit=success`,
      cancel_url: `https://app.example.com/jobs/${JOB}?deposit=cancelled`,
      // Stripe takes 30 minutes at the least: one more, so that a slow request is not refused.
      expires_at: Date.parse('2027-01-01T10:31:00Z') / 1000,
    });
  });
});

describe('payoutParams', () => {
  it('pays out the amount without the fee', () => {
    expect(
      payoutParams({ depositId: DEPOSIT, amountMinor: 15050, feeMinor: 1505, currency: 'eur' }),
    ).toEqual({ amount: 13545, currency: 'eur', metadata: { deposit_id: DEPOSIT } });
  });
});

describe('idempotency keys', () => {
  it('has one checkout key per deposit', () => {
    expect(checkoutKey(DEPOSIT)).toBe(`deposit:${DEPOSIT}:checkout`);
  });

  it('has a payout key that changes only when the deposit row does', () => {
    const paid = '2027-01-01T10:00:00.123456+00:00';
    const failed = '2027-01-02T10:00:00.123456+00:00';

    expect(payoutKey(DEPOSIT, paid)).toBe(`deposit:${DEPOSIT}:payout:20270101100000123456`);
    expect(payoutKey(DEPOSIT, paid)).toBe(payoutKey(DEPOSIT, paid));
    expect(payoutKey(DEPOSIT, failed)).not.toBe(payoutKey(DEPOSIT, paid));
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
});
