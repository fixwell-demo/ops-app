// The Checkout Session of a pending deposit. Neither its id nor its link is stored: the call of
// the request is made again, with the same idempotency key and parameters, and Stripe answers
// with the same session. That answer is the one of the first time, so the session is then read
// for what it is now. The result is remembered for a short while, so that reloading a page does
// not ask again each time.
//
// Stripe may drop a key after a day, and the same call then makes a second session: none is made
// for a deposit that old. stripe-mock ignores the keys: a new id each time.
import type Stripe from 'stripe';
import type { StripeConfig } from './config';
import {
  checkoutKey,
  checkoutSessionParams,
  isStale,
  safeCheckoutUrl,
  type DepositTerms,
} from './deposits';
import { stripeErrorCode } from './errors';

const CACHE_MS = 30_000;
const MAX_CACHED = 500;

export type CheckoutSession = { id: string; status: string | null; url: string | null };

export type SessionLookup =
  | { kind: 'session'; session: CheckoutSession }
  /** Stripe refused to make one: there is nothing to pay. */
  | { kind: 'refused' }
  /** Not known, so there may be a session that can be paid. */
  | { kind: 'unanswered' }
  /** The deposit is too old to ask about. */
  | { kind: 'stale' };

type Deposit = DepositTerms & { created_at: string };

const cache = new Map<string, { session: CheckoutSession; until: number }>();

export function forgetCheckoutSession(depositId: string): void {
  cache.delete(depositId);
}

function failure(error: unknown, creating: boolean): SessionLookup {
  console.error('Reading a Checkout Session failed:', stripeErrorCode(error));
  const refused = (error as { type?: unknown }).type === 'StripeInvalidRequestError';
  return { kind: creating && refused ? 'refused' : 'unanswered' };
}

export async function checkoutSession(
  stripe: Stripe,
  { appUrl, apiHost }: StripeConfig,
  deposit: Deposit,
): Promise<SessionLookup> {
  if (isStale(deposit.created_at)) return { kind: 'stale' };
  const cached = cache.get(deposit.id);
  if (cached && cached.until > Date.now()) return { kind: 'session', session: cached.session };

  let id: string;
  try {
    const created = await stripe.checkout.sessions.create(checkoutSessionParams(deposit, appUrl), {
      idempotencyKey: checkoutKey(deposit.id),
    });
    id = created.id;
  } catch (error) {
    return failure(error, true);
  }
  try {
    const now = await stripe.checkout.sessions.retrieve(id);
    const session = { id: now.id, status: now.status, url: safeCheckoutUrl(now.url, apiHost) };
    cache.delete(deposit.id);
    cache.set(deposit.id, { session, until: Date.now() + CACHE_MS });
    if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value ?? deposit.id);
    return { kind: 'session', session };
  } catch (error) {
    return failure(error, false);
  }
}
