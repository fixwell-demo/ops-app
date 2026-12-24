// The real verification of the SDK, with the Web Crypto provider the function uses, against the
// header its test helper makes.
import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { verifyStripeSignature } from './verify.ts';

const secret = ['whsec', 'verificationtest'].join('_');
const payload = JSON.stringify({ id: 'evt_test_1', object: 'event', note: 'café' });
const bytes = new TextEncoder().encode(payload);
const nowSeconds = () => Math.floor(Date.now() / 1000);

const header = (timestamp = nowSeconds()) =>
  Stripe.webhooks.generateTestHeaderString({ payload, secret, timestamp });

describe('verifyStripeSignature', () => {
  it('accepts what was signed with the secret, over the bytes', async () => {
    expect(await verifyStripeSignature(bytes, header(), secret)).toEqual(JSON.parse(payload));
  });

  it.each([
    ['a changed body', () => [new TextEncoder().encode(`${payload} `), header(), secret]],
    ['a timestamp over five minutes old', () => [bytes, header(nowSeconds() - 600), secret]],
    ['another secret', () => [bytes, header(), `${secret}x`]],
    ['no header', () => [bytes, '', secret]],
    ['a header of another form', () => [bytes, 'sha256=00', secret]],
  ])('rejects %s', async (_name, args) => {
    const [body, signature, key] = args() as [Uint8Array, string, string];

    await expect(verifyStripeSignature(body, signature, key)).rejects.toThrow();
  });
});
