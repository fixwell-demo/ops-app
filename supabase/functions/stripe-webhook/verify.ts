import Stripe from 'stripe';

// Web Crypto, in the Edge runtime and under Node alike: it is asynchronous, hence the async call.
const cryptoProvider = Stripe.createSubtleCryptoProvider();

/**
 * The event of a request that Stripe signed with this secret, over the raw bytes, at most five
 * minutes ago (the SDK's tolerance). Throws otherwise.
 */
export function verifyStripeSignature(
  rawBody: Uint8Array,
  signatureHeader: string,
  secret: string,
): Promise<unknown> {
  return Stripe.webhooks.constructEventAsync(
    rawBody,
    signatureHeader,
    secret,
    undefined,
    cryptoProvider,
  );
}
