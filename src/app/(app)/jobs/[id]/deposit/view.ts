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
  paid_late: 'Paid after the request was closed. Refund this payment in Stripe.',
};

const IN_PROGRESS: readonly DepositStatus[] = ['pending', 'paid', 'released'];

/** After a full refund nothing is paid out, whatever the status still says. */
export const isRefunded = ({ refunded_at }: DepositRow): boolean => refunded_at !== null;

export function statusLabel(deposit: DepositRow): string {
  const { status, returned_at } = deposit;
  if (isRefunded(deposit)) {
    return status === 'refunded' ? 'Refunded' : 'Refund recorded, no further payout';
  }
  return status === 'paid' && returned_at ? 'Payout returned, held again' : STATUS_LABELS[status];
}

/** The deposits in progress, or else the latest; the rest is history. Newest first. */
export function splitDeposits(deposits: DepositRow[]) {
  // A refunded one is over, whatever its status: the job can take a new request.
  const active = deposits.filter(
    (deposit) => IN_PROGRESS.includes(deposit.status) && !isRefunded(deposit),
  );
  const current = active.length > 0 ? active : deposits.slice(0, 1);
  return {
    current,
    history: deposits.filter((deposit) => !current.includes(deposit)),
    inProgress: active.length > 0,
  };
}
