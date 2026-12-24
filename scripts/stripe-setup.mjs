// Gives every subcontractor without one a connected account in Stripe's test mode, with manual
// payouts, and stores its id. Run by an operator or CI, never by the web app:
//   npm run stripe:setup
// It reads SUPABASE_URL, SUPABASE_SECRET_KEY, STRIPE_SECRET_KEY and, for stripe-mock,
// STRIPE_API_HOST, STRIPE_API_PORT and STRIPE_API_PROTOCOL. Against the local stack the Supabase
// secret key is asked of the CLI. Prints ids only, never a key or a message of either service.
//
// The nightly reset recreates the subcontractors without accounts, so it has to run after it.
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { createClient } from '@supabase/supabase-js';
import Stripe from 'stripe';

const STRIPE_HOST = 'api.stripe.com';
// As src/lib/stripe/config.ts: a mock may only be on this machine.
const MOCK_HOST = /^(localhost|host\.docker\.internal|::1|127(\.\d{1,3}){3})$/;
// The platform and its accounts have to be in the same region for a destination charge without
// `on_behalf_of`. With the IBAN of Stripe's testing page for that country.
const COUNTRY = 'DE';
const TEST_IBAN = 'DE89370400440532013000';

/**
 * The guard of src/lib/stripe/config.ts, which this script cannot import: test mode only, and
 * any value but a live key against a mock. Null when it must not start.
 *
 * @param {Record<string, string | undefined>} env
 */
export function stripeSettings(env) {
  const secretKey = env.STRIPE_SECRET_KEY;
  const host = env.STRIPE_API_HOST || undefined;
  const mocked = host !== undefined && host !== STRIPE_HOST;
  if (!secretKey || /^(sk|rk)_live_/.test(secretKey)) return null;
  if (mocked && !MOCK_HOST.test(host)) return null;
  if (!mocked && !secretKey.startsWith('sk_test_')) return null;
  return {
    secretKey,
    ...(mocked && {
      apiHost: {
        host,
        port: Number(env.STRIPE_API_PORT || 12111),
        protocol: env.STRIPE_API_PROTOCOL || 'http',
      },
    }),
  };
}

/**
 * An account that the platform answers for, without a Stripe dashboard and without anyone to
 * onboard: the values are those Stripe's testing pages give for passing verification. The same
 * for every run, as the idempotency key of the creation requires; the bank account and the
 * acceptance of the terms, which differ each time, are added by an update.
 *
 * @param {{ id: string, name: string, email: string | null }} subcontractor
 */
export function accountParams(subcontractor) {
  const [first, ...rest] = subcontractor.name.split(' ');
  const email = subcontractor.email ?? 'payouts@example.com';
  return {
    country: COUNTRY,
    email,
    controller: {
      stripe_dashboard: { type: 'none' },
      fees: { payer: 'application' },
      losses: { payments: 'application' },
      requirement_collection: 'application',
    },
    capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
    business_type: 'individual',
    business_profile: { mcc: '1799', url: 'https://accessible.stripe.com' },
    individual: {
      first_name: first,
      last_name: rest.join(' ') || first,
      email,
      phone: '0000000000',
      dob: { day: 1, month: 1, year: 1901 },
      address: {
        line1: 'address_full_match',
        city: 'Berlin',
        postal_code: '10115',
        country: COUNTRY,
      },
    },
    metadata: { subcontractor_id: subcontractor.id },
  };
}

const describe = (error) =>
  [error?.type, error?.code].filter((part) => typeof part === 'string').join(' ') || 'unknown';

const isLocal = (url) => ['127.0.0.1', 'localhost'].includes(new URL(url).hostname);

function readLocalSecretKey() {
  try {
    const status = execFileSync('supabase', ['status', '-o', 'env'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return parseEnv(status).SECRET_KEY;
  } catch {
    return undefined;
  }
}

const defaults = {
  createStripe: ({ secretKey, apiHost }) =>
    new Stripe(secretKey, { maxNetworkRetries: 2, telemetry: false, ...apiHost }),
  createAdmin: (url, secretKey) =>
    createClient(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } }),
  localSecretKey: readLocalSecretKey,
  print: (line) => console.log(line),
};

/** @returns {Promise<number>} the exit code */
export async function run(env, deps = {}) {
  const { createStripe, createAdmin, localSecretKey, print } = { ...defaults, ...deps };
  const host = env.STRIPE_API_HOST;
  if (host && host !== STRIPE_HOST && !MOCK_HOST.test(host)) {
    print('refused: STRIPE_API_HOST has to be a loopback address or host.docker.internal');
    return 1;
  }
  const settings = stripeSettings(env);
  if (!settings) {
    print('refused: STRIPE_SECRET_KEY has to be a test mode key (sk_test_)');
    return 1;
  }
  const url = env.SUPABASE_URL;
  const supabaseKey =
    env.SUPABASE_SECRET_KEY || (url && isLocal(url) ? localSecretKey() : undefined);
  if (!url || !supabaseKey) {
    print('refused: SUPABASE_URL and SUPABASE_SECRET_KEY are needed');
    return 1;
  }

  // A mock makes up its account ids, and every reset keeps them: never into a hosted database.
  if (settings.apiHost && !isLocal(url)) {
    print(
      'refused: a mock Stripe host (STRIPE_API_HOST) only goes with a local database (SUPABASE_URL)',
    );
    return 1;
  }

  const stripe = createStripe(settings);
  const supabase = createAdmin(url, supabaseKey);
  const { data, error } = await supabase
    .from('subcontractors')
    .select('id, name, email')
    .is('stripe_account_id', null)
    .order('id');
  if (error) {
    print(`failed: reading the subcontractors (${error.code})`);
    return 1;
  }

  let failures = 0;
  for (const subcontractor of data) {
    try {
      // The same account again if a run is repeated before its id was stored.
      const account = await stripe.accounts.create(accountParams(subcontractor), {
        idempotencyKey: `subcontractor:${subcontractor.id}:account`,
      });
      const bank = await stripe.tokens.create({
        bank_account: { country: COUNTRY, currency: 'eur', account_number: TEST_IBAN },
      });
      await stripe.accounts.update(account.id, {
        external_account: bank.id,
        tos_acceptance: { date: Math.floor(Date.now() / 1000), ip: '127.0.0.1' },
      });
      // Before the id is stored: a deposit can be requested as soon as it is.
      await stripe.balanceSettings.update(
        { payments: { payouts: { schedule: { interval: 'manual' } } } },
        { stripeAccount: account.id },
      );
      const stored = await supabase.rpc('set_subcontractor_account', {
        p_subcontractor_id: subcontractor.id,
        p_stripe_account_id: account.id,
      });
      if (stored.error || stored.data !== true) {
        failures += 1;
        print(`failed: ${subcontractor.id}: ${account.id} not stored (${stored.error?.code})`);
      } else {
        print(`subcontractor ${subcontractor.id}: ${account.id}`);
      }
    } catch (failure) {
      failures += 1;
      print(`failed: ${subcontractor.id}: ${describe(failure)}`);
    }
  }
  if (data.length === 0) print('every subcontractor has an account already');
  return failures === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await run(process.env);
}
