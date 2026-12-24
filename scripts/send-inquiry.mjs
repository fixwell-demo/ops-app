// Signs a fixture and posts it to the inbound webhook, as a sender would.
//   node scripts/send-inquiry.mjs --fixture plumbing [--url <url>] [--bad-signature]
//     [--stale] [--repeat <n>] [--keep-id]
import { createHmac, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs, parseEnv } from 'node:util';

const DEFAULT_URL = 'http://127.0.0.1:54321/functions/v1/inbound-inquiry';
const FIXTURES = new URL('../fixtures/inquiry.created/', import.meta.url);
// Older than the 300 seconds the receiver allows.
const STALE_SECONDS = 600;

/** @param {string[]} argv */
export function readOptions(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      fixture: { type: 'string' },
      url: { type: 'string', default: DEFAULT_URL },
      'bad-signature': { type: 'boolean', default: false },
      stale: { type: 'boolean', default: false },
      repeat: { type: 'string', default: '1' },
      'keep-id': { type: 'boolean', default: false },
    },
  });
  const { fixture, url } = values;
  if (!fixture || !/^[a-z0-9-]+$/.test(fixture)) {
    throw new Error('Name a file of fixtures/inquiry.created: --fixture <name>');
  }
  const repeat = Number(values.repeat);
  if (!Number.isInteger(repeat) || repeat < 1) throw new Error('--repeat takes a positive number');
  return {
    fixture,
    url,
    badSignature: values['bad-signature'],
    stale: values.stale,
    repeat,
    keepId: values['keep-id'],
  };
}

/**
 * @param {object} opts
 * @param {Record<string, unknown>} opts.event the fixture
 * @param {string} opts.secret
 * @param {Date} [opts.now]
 * @param {boolean} [opts.keepId] send the fixture as it is, so that a repeat is a retry
 * @param {boolean} [opts.badSignature]
 * @param {boolean} [opts.stale]
 */
export function buildRequest({ event, secret, now = new Date(), keepId, badSignature, stale }) {
  const sent = keepId ? event : { ...event, id: randomUUID(), occurred_at: now.toISOString() };
  const body = JSON.stringify(sent);
  const timestamp = String(Math.floor(now.getTime() / 1000) - (stale ? STALE_SECONDS : 0));
  const signature = createHmac('sha256', badSignature ? `not-${secret}` : secret)
    .update(`${timestamp}.${body}`)
    .digest('hex');
  return {
    body,
    headers: {
      'Content-Type': 'application/json',
      'X-Fixwell-Event': 'inquiry.created',
      'X-Fixwell-Delivery': randomUUID(),
      'X-Fixwell-Timestamp': timestamp,
      'X-Fixwell-Signature': `sha256=${signature}`,
    },
  };
}

async function readSecret() {
  if (process.env.INBOUND_HMAC_SECRET) return process.env.INBOUND_HMAC_SECRET;
  const file = await readFile('.env.local', 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const secret = parseEnv(file).INBOUND_HMAC_SECRET;
  if (!secret) throw new Error('INBOUND_HMAC_SECRET is not set. Run: npm run env:local');
  return secret;
}

async function main() {
  const options = readOptions(process.argv.slice(2));
  const event = JSON.parse(await readFile(new URL(`${options.fixture}.json`, FIXTURES), 'utf8'));
  const secret = await readSecret();
  for (let sent = 0; sent < options.repeat; sent++) {
    const { headers, body } = buildRequest({ ...options, event, secret });
    const response = await fetch(options.url, { method: 'POST', headers, body });
    console.log(response.status, await response.text());
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  await main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
