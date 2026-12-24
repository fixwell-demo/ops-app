// Server only, read while the app runs, as src/lib/env.ts is. Stripe is an optional part of the
// app: without a usable setting it says that payments are not connected.
import { z } from 'zod';

export type StripeApiHost = { host: string; port: number; protocol: 'http' | 'https' };

export type StripeConfig = {
  secretKey: string;
  /** Where the payment page sends the customer back to. */
  appUrl: string;
  /** Only for stripe-mock, locally and in CI. */
  apiHost?: StripeApiHost;
};

const STRIPE_HOST = 'api.stripe.com';
const DEFAULT_MOCK_PORT = 12111;
// The only places a mock may be: this machine, or the Docker host seen from a container. The
// key is never sent to another host because of a setting.
const MOCK_HOST = /^(localhost|host\.docker\.internal|::1|127(\.\d{1,3}){3})$/;

/** An address of its own that takes no money: anything but Stripe's. */
export const isMocked = (apiHost: StripeApiHost | undefined): boolean =>
  apiHost !== undefined && apiHost.host !== STRIPE_HOST;

/**
 * Test mode only. A live key is refused wherever it would be sent; against a mock, which takes
 * no money, any other value will do.
 */
export function keyAllowed(secretKey: string, mocked: boolean): boolean {
  if (!secretKey || /^(sk|rk)_live_/.test(secretKey)) return false;
  return mocked || secretKey.startsWith('sk_test_');
}

const settingsSchema = z.object({
  STRIPE_API_HOST: z.string().optional(),
  STRIPE_API_PORT: z.coerce.number().int().min(1).max(65535).default(DEFAULT_MOCK_PORT),
  STRIPE_API_PROTOCOL: z.enum(['http', 'https']).default('http'),
  APP_URL: z.url({ protocol: /^https?$/ }),
});

const reported = new Set<string>();

/** Once per process. Values can end up in logs, so only the name is written. */
function report(name: string, problem: string): null {
  if (!reported.has(name)) {
    reported.add(name);
    console.error(`Environment variable ${name} is ${problem}: running without payments`);
  }
  return null;
}

/** Null when payments are not connected. */
export function stripeConfig(): StripeConfig | null {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) return null;

  // An empty variable counts as unset: .env.example lists them all without values.
  const parsed = settingsSchema.safeParse(
    Object.fromEntries(
      Object.keys(settingsSchema.shape).map((name) => [name, process.env[name] || undefined]),
    ),
  );
  if (!parsed.success)
    return report(String(parsed.error.issues[0].path[0]), 'missing or malformed');

  const { STRIPE_API_HOST: host, APP_URL } = parsed.data;
  const mocked = host !== undefined && host !== STRIPE_HOST;
  if (mocked && !MOCK_HOST.test(host)) {
    return report('STRIPE_API_HOST', 'not a loopback address or host.docker.internal');
  }
  if (!keyAllowed(secretKey, mocked)) return report('STRIPE_SECRET_KEY', 'not a test key');

  return {
    secretKey,
    appUrl: new URL(APP_URL).origin,
    // Stripe's own address is left to the SDK: the port and protocol are those of a mock.
    ...(mocked && {
      apiHost: {
        host,
        port: parsed.data.STRIPE_API_PORT,
        protocol: parsed.data.STRIPE_API_PROTOCOL,
      },
    }),
  };
}
