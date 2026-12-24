// Server only: never imported by a client component (src/app/access-rules.test.ts).
import Stripe from 'stripe';
import { keyAllowed, type StripeConfig } from './config';

/** The version the installed SDK ships with: an upgrade of the SDK fails the type check here. */
export const API_VERSION: NonNullable<ConstructorParameters<typeof Stripe>[1]>['apiVersion'] =
  '2026-12-16.endive';

// A page render or a form waits for the answer.
const TIMEOUT_MS = 10_000;

export function createStripe({ secretKey, apiHost }: StripeConfig): Stripe {
  // Asked again here, so that no other way of building a config reaches Stripe with such a key.
  const mocked = apiHost !== undefined && apiHost.host !== 'api.stripe.com';
  if (!keyAllowed(secretKey, mocked)) {
    throw new Error('Only a Stripe test mode key is accepted');
  }
  return new Stripe(secretKey, {
    apiVersion: API_VERSION,
    appInfo: { name: 'fixwell-ops-app', url: 'https://github.com/fixwell-demo/ops-app' },
    maxNetworkRetries: 1,
    timeout: TIMEOUT_MS,
    telemetry: false,
    ...apiHost,
  });
}
