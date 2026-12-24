// The link to the payment page of a pending deposit. It is not stored: it is asked of Stripe by
// the session id in the database, and remembered for a short while so that reloading a page does
// not ask again each time.
import type Stripe from 'stripe';
import type { StripeApiHost } from './config';
import { safeCheckoutUrl } from './deposits';
import { stripeErrorCode } from './errors';

const CACHE_MS = 30_000;
const MAX_CACHED = 500;

export type CheckoutPage = { status: string | null; url: string | null };

const cache = new Map<string, { page: CheckoutPage; until: number }>();

export function forgetCheckoutPage(sessionId: string): void {
  cache.delete(sessionId);
}

export async function checkoutPage(
  stripe: Stripe,
  sessionId: string,
  mock?: StripeApiHost,
): Promise<CheckoutPage> {
  const cached = cache.get(sessionId);
  if (cached && cached.until > Date.now()) return cached.page;

  try {
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    const page = { status: session.status, url: safeCheckoutUrl(session.url, mock) };
    cache.delete(sessionId);
    cache.set(sessionId, { page, until: Date.now() + CACHE_MS });
    if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value ?? sessionId);
    return page;
  } catch (error) {
    console.error('Reading a Checkout Session failed:', stripeErrorCode(error));
    return { status: null, url: null };
  }
}
