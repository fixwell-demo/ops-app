// Sends a signed test event about a deposit to the Stripe webhook, as Stripe would.
//   npm run send:stripe-event -- --type <event type> --deposit <deposit id>
//     [--as fixwell.manager] [--url <url>] [--bad-signature] [--stale] [--repeat <n>]
//     [--override <field of data.object>=<value>]... [--account <acct id, or empty>]
// The deposit is read through a demo login, never with the service role. The event is built from
// fixtures/stripe/<type>.json and the deposit, and signed with STRIPE_WEBHOOK_SECRET of
// .env.local. Prints the answer of the function, never the secret.
import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs, parseEnv } from 'node:util';
import { createClient } from '@supabase/supabase-js';
import Stripe from 'stripe';
import { PASSWORD } from './seed-job-files.mjs';

const DEFAULT_URL = 'http://127.0.0.1:54321/functions/v1/stripe-webhook';
const FIXTURES = new URL('../fixtures/stripe/', import.meta.url);
// Older than the five minutes the SDK allows.
const STALE_SECONDS = 600;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEMO_ACCOUNT = /^[a-z]+\.[a-z0-9]+$/;
const COLUMNS =
  'id, job_id, amount_minor, fee_minor, currency, stripe_account_id, payout_epoch, ' +
  'stripe_payment_intent_id';

export const EVENT_TYPES = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'checkout.session.expired',
  'payout.paid',
  'payout.failed',
  'payout.canceled',
  'charge.refunded',
];

/** @param {string[]} argv */
export function readOptions(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      type: { type: 'string' },
      deposit: { type: 'string' },
      as: { type: 'string', default: 'fixwell.manager' },
      url: { type: 'string', default: DEFAULT_URL },
      'bad-signature': { type: 'boolean', default: false },
      stale: { type: 'boolean', default: false },
      repeat: { type: 'string', default: '1' },
      override: { type: 'string', multiple: true, default: [] },
      account: { type: 'string' },
    },
  });
  const { type, deposit, url, account } = values;
  if (!EVENT_TYPES.includes(type))
    throw new Error(`--type takes one of: ${EVENT_TYPES.join(', ')}`);
  if (!UUID.test(deposit ?? '')) throw new Error('--deposit takes the id of a deposit');
  if (!DEMO_ACCOUNT.test(values.as)) {
    throw new Error('--as takes a demo login, as fixwell.manager');
  }
  const repeat = Number(values.repeat);
  if (!Number.isInteger(repeat) || repeat < 1) throw new Error('--repeat takes a positive number');
  const overrides = values.override.map((pair) => {
    const at = pair.indexOf('=');
    if (at < 1) throw new Error('--override takes <field>=<value>');
    return [pair.slice(0, at), pair.slice(at + 1)];
  });
  return {
    type,
    deposit,
    as: values.as,
    url,
    badSignature: values['bad-signature'],
    stale: values.stale,
    repeat,
    overrides,
    account,
  };
}

const newId = (prefix) => `${prefix}_${randomBytes(12).toString('hex')}`;

/** What the event says about the deposit: what apply_stripe_event compares. */
function objectOf(type, deposit, seconds) {
  const { id, amount_minor: amount, fee_minor: fee, currency } = deposit;
  const intent = deposit.stripe_payment_intent_id ?? newId('pi');
  if (type.startsWith('payout.')) {
    return {
      id: newId('po'),
      amount: amount - fee,
      currency,
      metadata: { deposit_id: id, payout_epoch: String(deposit.payout_epoch) },
      created: seconds,
      arrival_date: seconds,
    };
  }
  if (type === 'charge.refunded') {
    return {
      id: newId('ch'),
      amount,
      amount_captured: amount,
      amount_refunded: amount,
      currency,
      metadata: { deposit_id: id },
      payment_intent: intent,
    };
  }
  return {
    id: newId('cs_test'),
    amount_subtotal: amount,
    amount_total: amount,
    currency,
    client_reference_id: id,
    metadata: { deposit_id: id },
    payment_intent: intent,
  };
}

/** Text stays text, as in Stripe's metadata; anything else is read as JSON where it can be. */
function override(object, path, value) {
  const names = path.split('.');
  const last = names.pop();
  let target = object;
  for (const name of names) target = target[name] ??= {};
  if (typeof target[last] === 'string') {
    target[last] = value;
    return;
  }
  try {
    target[last] = JSON.parse(value);
  } catch {
    target[last] = value;
  }
}

/**
 * @param {object} opts
 * @param {any} opts.fixture the file of fixtures/stripe for the type
 * @param {any} opts.deposit the row
 * @param {string[][]} [opts.overrides] pairs of a field of data.object and its value
 * @param {string} [opts.account] the connected account; empty for none
 * @param {Date} [opts.now]
 */
export function buildEvent({ fixture, deposit, overrides = [], account, now = new Date() }) {
  const seconds = Math.floor(now.getTime() / 1000);
  const object = { ...fixture.data.object, ...objectOf(fixture.type, deposit, seconds) };
  for (const [path, value] of overrides) override(object, path, value);
  // Events of a connected account name it; those of the platform have no such field.
  const from = account ?? (fixture.type.startsWith('payout.') ? deposit.stripe_account_id : '');
  return {
    ...fixture,
    id: newId('evt'),
    created: seconds,
    ...(from ? { account: from } : {}),
    data: { object },
  };
}

/**
 * @param {object} opts
 * @param {object} opts.event
 * @param {string} opts.secret
 * @param {boolean} [opts.badSignature]
 * @param {boolean} [opts.stale]
 */
export function buildRequest({ event, secret, badSignature, stale }) {
  const body = JSON.stringify(event);
  const signature = Stripe.webhooks.generateTestHeaderString({
    payload: body,
    secret: badSignature ? `${secret}-wrong` : secret,
    timestamp: Math.floor(Date.now() / 1000) - (stale ? STALE_SECONDS : 0),
  });
  return {
    body,
    headers: { 'Content-Type': 'application/json', 'Stripe-Signature': signature },
  };
}

async function readSettings() {
  const file = await readFile('.env.local', 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const settings = { ...parseEnv(file), ...process.env };
  for (const name of ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'STRIPE_WEBHOOK_SECRET']) {
    if (!settings[name]) throw new Error(`${name} is not set. Run: npm run env:local`);
  }
  return settings;
}

async function readDeposit(settings, account, id) {
  const supabase = createClient(settings.SUPABASE_URL, settings.SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const signedIn = await supabase.auth.signInWithPassword({
    email: `${account}@example.com`,
    password: PASSWORD,
  });
  if (signedIn.error) throw new Error(`Signing in as ${account} failed: ${signedIn.error.code}`);
  try {
    const { data, error } = await supabase.from('deposits').select(COLUMNS).eq('id', id);
    if (error) throw new Error(`Reading the deposit failed: ${error.code}`);
    if (data.length === 0) throw new Error(`${account} sees no such deposit`);
    return data[0];
  } finally {
    // This session only: visitors share the login.
    await supabase.auth.signOut({ scope: 'local' });
  }
}

async function main() {
  const options = readOptions(process.argv.slice(2));
  const settings = await readSettings();
  const deposit = await readDeposit(settings, options.as, options.deposit);
  const file = new URL(`${options.type}.json`, FIXTURES);
  const fixture = JSON.parse(await readFile(file, 'utf8'));
  // The same event each time, so that a repeat is a redelivery.
  const event = buildEvent({ ...options, fixture, deposit });
  const secret = settings.STRIPE_WEBHOOK_SECRET;
  for (let sent = 0; sent < options.repeat; sent++) {
    const request = buildRequest({ ...options, event, secret });
    const response = await fetch(options.url, { method: 'POST', ...request });
    console.log(response.status, await response.text());
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  await main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
