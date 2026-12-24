// The Checkout Session of a pending deposit. Neither its id nor its link is stored: the call of
// the request is made again, with the same idempotency key and parameters, and Stripe answers
// with the same session. That answer is the one of the first time, so the session is then read
// for what it is now. The result is remembered for a short while, so that reloading a page does
// not ask again each time.
//
// Stripe forgets a key after a day; a call after that carries an expiry in the past, which it
// refuses, so no second session comes of it. stripe-mock ignores the keys: a new id each time.
import type Stripe from 'stripe';
import type { StripeConfig } from './config';
import { checkoutKey, checkoutSessionParams, safeCheckoutUrl, type DepositTerms } from './deposits';
import { stripeErrorCode } from './errors';

const CACHE_MS = 30_000;
const MAX_CACHED = 500;

export type CheckoutSession = { id: string; status: string | null; url: string | null };

const cache = new Map<string, { session: CheckoutSession; until: number }>();

export function forgetCheckoutSession(depositId: string): void {
  cache.delete(depositId);
}

/** Null when Stripe does not give one. */
export async function checkoutSession(
  stripe: Stripe,
  { appUrl, apiHost }: StripeConfig,
  deposit: DepositTerms,
): Promise<CheckoutSession | null> {
  const cached = cache.get(deposit.id);
  if (cached && cached.until > Date.now()) return cached.session;

  try {
    const created = await stripe.checkout.sessions.create(checkoutSessionParams(deposit, appUrl), {
      idempotencyKey: checkoutKey(deposit.id),
    });
    const now = await stripe.checkout.sessions.retrieve(created.id);
    const session = { id: now.id, status: now.status, url: safeCheckoutUrl(now.url, apiHost) };
    cache.delete(deposit.id);
    cache.set(deposit.id, { session, until: Date.now() + CACHE_MS });
    if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value ?? deposit.id);
    return session;
  } catch (error) {
    console.error('Reading a Checkout Session failed:', stripeErrorCode(error));
    return null;
  }
}
