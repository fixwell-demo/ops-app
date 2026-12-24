import { describe, expect, it } from 'vitest';
import type { DepositRow } from './database';
import { returnMessage, splitDeposits, statusLabel } from './view';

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
    ['paid', '2027-01-03T00:00:00Z', 'Payout returned, held again'],
    ['released', '2027-01-03T00:00:00Z', 'Payout released'],
  ] as const)('says %s (returned: %s) as "%s"', (status, returnedAt, label) => {
    expect(statusLabel(deposit({ status, returned_at: returnedAt }))).toBe(label);
  });
});

describe('splitDeposits', () => {
  it('has nothing to show for a job without deposits', () => {
    expect(splitDeposits([])).toEqual({ current: [], history: [], inProgress: false });
  });

  it.each(['expired', 'paid_out', 'refunded', 'failed'] as const)(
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

describe('returnMessage', () => {
  const waiting = 'Thank you. Waiting for the payment provider to confirm.';
  const notPaid = 'The payment was not completed.';

  it.each([
    ['success', 'pending', waiting],
    ['success', 'paid', null],
    ['success', 'expired', null],
    ['cancelled', 'pending', notPaid],
    ['cancelled', 'expired', notPaid],
    ['cancelled', 'paid', null],
    ['other', 'pending', null],
    [undefined, 'pending', null],
  ] as const)('after "%s" with a %s deposit: %s', (outcome, status, message) => {
    expect(returnMessage(outcome, [deposit({ status })])).toBe(message);
  });

  it('says nothing for a job without a deposit: the address alone proves nothing', () => {
    expect(returnMessage('success', [])).toBeNull();
  });
});
