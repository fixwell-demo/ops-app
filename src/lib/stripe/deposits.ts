// What is asked of Stripe for a deposit and its payout. Amounts are integers in minor units.
import type Stripe from 'stripe';
import type { StripeApiHost } from './config';

export const MIN_AMOUNT_MINOR = 500;
export const MAX_AMOUNT_MINOR = 50_000;
export const FEE_PERCENT = 10;

// Stripe takes 30 minutes to 24 hours. One minute over the least, for the time the call takes.
const SESSION_SECONDS = 31 * 60;
const CHECKOUT_HOST = 'checkout.stripe.com';

/** "150", "150.5" or "150,50" as minor units; null for anything else. */
export function parseAmount(text: string): number | null {
  const match = /^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

export const isAllowedAmount = (minor: number): boolean =>
  Number.isInteger(minor) && minor >= MIN_AMOUNT_MINOR && minor <= MAX_AMOUNT_MINOR;

/** As request_deposit computes it: rounded down. */
export const feeFor = (amountMinor: number): number =>
  Math.floor((amountMinor * FEE_PERCENT) / 100);

type Terms = { depositId: string; amountMinor: number; feeMinor: number; currency: string };

/**
 * A destination charge: the platform charges, the whole amount moves to the subcontractor's
 * account and the fee comes back. Nothing of the customer goes to Stripe from here.
 */
export function checkoutSessionParams({
  depositId,
  jobId,
  amountMinor,
  feeMinor,
  currency,
  destination,
  appUrl,
  now,
}: Terms & {
  jobId: string;
  destination: string;
  appUrl: string;
  now: number;
}): Stripe.Checkout.SessionCreateParams {
  const back = (outcome: 'success' | 'cancelled') => `${appUrl}/jobs/${jobId}?deposit=${outcome}`;
  return {
    mode: 'payment',
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency,
          unit_amount: amountMinor,
          product_data: { name: `Deposit for job ${jobId.slice(-8)}` },
        },
      },
    ],
    payment_intent_data: {
      transfer_data: { destination },
      application_fee_amount: feeMinor,
    },
    client_reference_id: depositId,
    metadata: { deposit_id: depositId },
    success_url: back('success'),
    cancel_url: back('cancelled'),
    expires_at: Math.floor(now / 1000) + SESSION_SECONDS,
  };
}

/** What the subcontractor receives, paid from their connected account to their bank. */
export function payoutParams({
  depositId,
  amountMinor,
  feeMinor,
  currency,
}: Terms): Stripe.PayoutCreateParams {
  return { amount: amountMinor - feeMinor, currency, metadata: { deposit_id: depositId } };
}

export const checkoutKey = (depositId: string): string => `deposit:${depositId}:checkout`;

/**
 * One key per state of the deposit row. A second click, or a retry after the database did not
 * record the payout, reads the same `updated_at` and gets the same payout back from Stripe. A
 * payout that failed or was returned has changed the row, so the next release is a new one.
 */
export const payoutKey = (depositId: string, updatedAt: string): string =>
  `deposit:${depositId}:payout:${updatedAt.replace(/\+00:00$|Z$/, '').replace(/\D/g, '')}`;

/** Only the hosted payment page, or the configured mock, is ever linked. */
export function safeCheckoutUrl(
  value: string | null | undefined,
  mock?: StripeApiHost,
): string | null {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.username || url.password) return null;
  if (url.origin === `https://${CHECKOUT_HOST}`) return value;
  return mock && url.origin === new URL(`${mock.protocol}://${mock.host}:${mock.port}`).origin
    ? value
    : null;
}
