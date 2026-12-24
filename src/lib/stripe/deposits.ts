// What is asked of Stripe for a deposit and its payout. Amounts are integers in minor units.
import type Stripe from 'stripe';
import type { StripeApiHost } from './config';

export const MIN_AMOUNT_MINOR = 500;
export const MAX_AMOUNT_MINOR = 50_000;
export const FEE_PERCENT = 10;

export const CURRENCY = 'eur';

const HOUR_MS = 60 * 60 * 1000;
// Stripe keeps an idempotency key for 24 hours at least and may drop it after that: the same
// create would then open a second session that can be paid. An hour short of it, to be safe.
const STALE_AFTER_MS = 23 * HOUR_MS;
// What `expire_deposit` asks: a session lives 24 hours, Stripe's default.
const CLOSABLE_AFTER_MS = 24 * HOUR_MS + 5 * 60 * 1000;
const CHECKOUT_HOST = 'checkout.stripe.com';

/** "150", "150.5" or "150,50" as minor units; null for anything else. */
export function parseAmount(text: string): number | null {
  const match = /^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

export const isAllowedAmount = (minor: number): boolean =>
  Number.isInteger(minor) && minor >= MIN_AMOUNT_MINOR && minor <= MAX_AMOUNT_MINOR;

/** Too old to ask Stripe for its session. */
export const isStale = (createdAt: string, now = Date.now()): boolean =>
  now - Date.parse(createdAt) >= STALE_AFTER_MS;

/** From when the database lets a pending deposit be closed. */
export const closableAt = (createdAt: string): Date =>
  new Date(Date.parse(createdAt) + CLOSABLE_AFTER_MS);

/** As request_deposit computes it: rounded down. */
export const feeFor = (amountMinor: number): number =>
  Math.floor((amountMinor * FEE_PERCENT) / 100);

/** What was fixed when the deposit was requested, as the database row holds it. */
export type DepositTerms = {
  id: string;
  job_id: string;
  amount_minor: number;
  fee_minor: number;
  currency: string;
  stripe_account_id: string;
};

/**
 * A destination charge: the platform charges, the whole amount moves to the subcontractor's
 * account and the fee comes back. Built from the stored deposit alone: a repeated call with the
 * same idempotency key must send the same, and Stripe then answers with the same session. So
 * nothing here depends on the time of the call, and the session gets Stripe's 24 hours.
 * Nothing that changes the total is offered (no codes, tax, tips or local prices), and nothing
 * of the customer goes to Stripe from here.
 */
export function checkoutSessionParams(
  deposit: DepositTerms,
  appUrl: string,
): Stripe.Checkout.SessionCreateParams {
  return {
    mode: 'payment',
    // A delayed method (bank debit) would let a deposit be closed while its payment is in flight.
    allowed_payment_method_types: ['card'],
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: deposit.currency,
          unit_amount: deposit.amount_minor,
          product_data: { name: `Deposit for job ${deposit.job_id.slice(-8)}` },
        },
      },
    ],
    payment_intent_data: {
      transfer_data: { destination: deposit.stripe_account_id },
      application_fee_amount: deposit.fee_minor,
      // Stripe copies this to the charge, so a refund that overtakes the paid event is found.
      metadata: { deposit_id: deposit.id },
    },
    adaptive_pricing: { enabled: false },
    client_reference_id: deposit.id,
    metadata: { deposit_id: deposit.id },
    // Public pages: the customer who pays has no account here.
    success_url: `${appUrl}/pay/thanks`,
    cancel_url: `${appUrl}/pay/cancelled`,
  };
}

/** What the subcontractor receives, paid from their connected account to their bank. */
export function payoutParams(
  deposit: Pick<DepositTerms, 'id' | 'amount_minor' | 'fee_minor' | 'currency'>,
  epoch: number,
): Stripe.PayoutCreateParams {
  return {
    amount: deposit.amount_minor - deposit.fee_minor,
    currency: deposit.currency,
    metadata: { deposit_id: deposit.id, payout_epoch: String(epoch) },
  };
}

export const checkoutKey = (depositId: string): string => `deposit:${depositId}:checkout`;

/** The epoch changes only when an event says that a payout failed or came back. */
export const payoutKey = (depositId: string, epoch: number): string =>
  `deposit:${depositId}:payout:${epoch}`;

/** Only the hosted payment page, or the configured mock, is ever linked. */
export function safeCheckoutUrl(
  value: string | null | undefined,
  mock?: StripeApiHost,
): string | null {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.username || url.password) return null;
  if (url.origin === `https://${CHECKOUT_HOST}`) return value;
  if (!mock) return null;
  // An IPv6 address stands in brackets in a URL.
  const host = mock.host.includes(':') ? `[${mock.host}]` : mock.host;
  return url.origin === new URL(`${mock.protocol}://${host}:${mock.port}`).origin ? value : null;
}
