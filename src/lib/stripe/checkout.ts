// The Checkout Session of a pending deposit. Neither its id nor its link is stored: the call of
// the request is made again, with the same idempotency key and parameters, and Stripe answers
// with the same session. That answer is the one of the first time, so the session is then read
// for what it is now.
//
// What Stripe is asked is bounded, so that reloading a page does not ask again each time: one
// call per deposit at a time, its answer kept for a while, and a failure kept too.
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
// Shorter, so that the link is soon back once Stripe answers again.
const FAILURE_CACHE_MS = 15_000;
const MAX_CACHED = 100;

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

function failure(error: unknown, creating: boolean): SessionLookup {
  console.error('Reading a Checkout Session failed:', stripeErrorCode(error));
  const refused = (error as { type?: unknown }).type === 'StripeInvalidRequestError';
  return { kind: creating && refused ? 'refused' : 'unanswered' };
}

async function ask(
  stripe: Stripe,
  { appUrl, apiHost }: StripeConfig,
  deposit: Deposit,
): Promise<SessionLookup> {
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
    const url = safeCheckoutUrl(now.url, apiHost);
    return { kind: 'session', session: { id: now.id, status: now.status, url } };
  } catch (error) {
    return failure(error, false);
  }
}

type Entry = { result: Promise<SessionLookup>; until: number; forgotten: boolean };

export function createSessionLookup({ now = () => Date.now() }: { now?: () => number } = {}) {
  const entries = new Map<string, Entry>();

  function lookup(stripe: Stripe, config: StripeConfig, deposit: Deposit): Promise<SessionLookup> {
    if (isStale(deposit.created_at, now())) return Promise.resolve({ kind: 'stale' });
    const known = entries.get(deposit.id);
    if (known && known.until > now()) return known.result;

    // `until` is open while the call is under way, so that everyone waits for that one.
    const entry: Entry = {
      result: ask(stripe, config, deposit),
      until: Infinity,
      forgotten: false,
    };
    entries.delete(deposit.id);
    entries.set(deposit.id, entry);
    if (entries.size > MAX_CACHED) entries.delete(entries.keys().next().value ?? deposit.id);
    void entry.result.then(({ kind }) => {
      const kept = kind === 'session' ? CACHE_MS : FAILURE_CACHE_MS;
      entry.until = entry.forgotten ? 0 : now() + kept;
    });
    return entry.result;
  }

  /** The next lookup asks again. A call under way is still shared, but its answer is not kept. */
  function forget(depositId: string): void {
    const entry = entries.get(depositId);
    if (!entry) return;
    if (entry.until === Infinity) entry.forgotten = true;
    else entries.delete(depositId);
  }

  return { lookup, forget };
}

export const { lookup: checkoutSession, forget: forgetCheckoutSession } = createSessionLookup();
