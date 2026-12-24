import { describe, expect, it } from 'vitest';
import type { DepositRow } from './database';
import { isRefunded, splitDeposits, statusLabel } from './view';

const deposit = (values: Partial<DepositRow>): DepositRow => ({
  id: 'd1',
  job_id: 'j1',
  subcontractor_id: 's1',
  amount_minor: 15000,
  fee_minor: 1500,
  currency: 'eur',
  status: 'pending',
  stripe_account_id: 'acct_Test1',
  returned_at: null,
  refunded_at: null,
  stripe_payment_intent_id: null,
  released_at: null,
  created_at: '2027-01-01T00:00:00Z',
  ...values,
});

describe('statusLabel', () => {
  it.each([
    ['pending', null, 'Waiting for payment'],
    ['paid', null, 'Paid, held for the subcontractor'],
    ['released', null, 'Payout released'],
    ['paid_out', null, 'Paid out'],
    ['expired', null, 'Expired'],
    ['failed', null, 'Payment failed'],
    ['refunded', null, 'Refunded'],
    ['paid_late', null, 'Paid after the request was closed. Refund this payment in Stripe.'],
    ['paid', '2027-01-03T00:00:00Z', 'Payout returned, held again'],
    ['released', '2027-01-03T00:00:00Z', 'Payout released'],
  ] as const)('says %s (returned: %s) as "%s"', (status, returnedAt, label) => {
    expect(statusLabel(deposit({ status, returned_at: returnedAt }))).toBe(label);
  });
});

describe('a refunded deposit', () => {
  const refunded_at = '2027-01-04T00:00:00Z';

  it.each([
    ['refunded', 'Refunded'],
    ['pending', 'Refund recorded, no further payout'],
    ['released', 'Refund recorded, no further payout'],
    ['paid_out', 'Refund recorded, no further payout'],
  ] as const)('with status %s says "%s"', (status, label) => {
    const one = deposit({ status, refunded_at, returned_at: '2027-01-03T00:00:00Z' });

    expect(statusLabel(one)).toBe(label);
    expect(isRefunded(one)).toBe(true);
  });

  it('is told apart from one that was not', () => {
    expect(isRefunded(deposit({ status: 'paid' }))).toBe(false);
  });
});

describe('splitDeposits', () => {
  it('has nothing to show for a job without deposits', () => {
    expect(splitDeposits([])).toEqual({ current: [], history: [], inProgress: false });
  });

  it.each(['expired', 'paid_out', 'refunded', 'failed', 'paid_late'] as const)(
    'shows a %s latest deposit, and allows another',
    (status) => {
      const latest = deposit({ id: 'b', status });
      const older = deposit({ id: 'a', status: 'expired' });

      expect(splitDeposits([latest, older])).toEqual({
        current: [latest],
        history: [older],
        inProgress: false,
      });
    },
  );

  it.each(['pending', 'paid', 'released'] as const)(
    'does not count a refunded %s deposit as in progress',
    (status) => {
      const refunded = deposit({ status, refunded_at: '2027-01-04T00:00:00Z' });

      expect(splitDeposits([refunded])).toEqual({
        current: [refunded],
        history: [],
        inProgress: false,
      });
    },
  );

  // A returned payout can sit next to a newer deposit: each is released on its own.
  it('shows every deposit that is in progress', () => {
    const newer = deposit({ id: 'b' });
    const older = deposit({ id: 'x', status: 'expired' });
    const returned = deposit({ id: 'a', status: 'paid', returned_at: '2027-01-03T00:00:00Z' });

    expect(splitDeposits([newer, older, returned])).toEqual({
      current: [newer, returned],
      history: [older],
      inProgress: true,
    });
  });
});
