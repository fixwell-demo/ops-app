// What the Deposit panel says.
import type { DepositRow, DepositStatus } from './database';

const STATUS_LABELS: Record<DepositStatus, string> = {
  pending: 'Waiting for payment',
  paid: 'Paid, held for the subcontractor',
  released: 'Payout released',
  paid_out: 'Paid out',
  expired: 'Expired',
  failed: 'Payment failed',
  refunded: 'Refunded',
};

const IN_PROGRESS: readonly DepositStatus[] = ['pending', 'paid', 'released'];

export function statusLabel({ status, returned_at }: DepositRow): string {
  return status === 'paid' && returned_at ? 'Payout returned, held again' : STATUS_LABELS[status];
}

/** The deposits in progress, or else the latest; the rest is history. Newest first. */
export function splitDeposits(deposits: DepositRow[]) {
  const active = deposits.filter(({ status }) => IN_PROGRESS.includes(status));
  const current = active.length > 0 ? active : deposits.slice(0, 1);
  return {
    current,
    history: deposits.filter((deposit) => !current.includes(deposit)),
    inProgress: active.length > 0,
  };
}

/**
 * What to say to whoever comes back from the payment page. The address proves nothing: it is
 * only ever said next to what the database holds.
 */
export function returnMessage(outcome: string | undefined, [latest]: DepositRow[]): string | null {
  if (!latest) return null;
  if (outcome === 'success' && latest.status === 'pending') {
    return 'Thank you. Waiting for the payment provider to confirm.';
  }
  if (outcome === 'cancelled' && ['pending', 'expired', 'failed'].includes(latest.status)) {
    return 'The payment was not completed.';
  }
  return null;
}
