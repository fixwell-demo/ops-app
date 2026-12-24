// Writes the local settings: the public Supabase values of the running stack and the settings
// for stripe-mock to .env.local, and the webhook secrets to it and to the file the Edge runtime
// reads. With --function-secrets only the latter file is written: the runtime reads it when the
// stack starts, so it has to exist by then.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';

const FILE = '.env.local';
const FUNCTIONS_FILE = 'supabase/functions/.env';
const COMPANY_SLUG = 'fixwell';
// The local gateway appends its own address to x-forwarded-for, so every local caller would
// share one allowance of refused requests. It passes this header through as sent, which lets
// the tests be a caller each. Not copied to .env.local: the app keeps its default.
const CLIENT_IP_HEADER = 'cf-connecting-ip';

// Name printed by `supabase status -o env` -> name the app reads. Public values only.
const NAMES = {
  API_URL: 'SUPABASE_URL',
  PUBLISHABLE_KEY: 'SUPABASE_PUBLISHABLE_KEY',
};

const NOT_RUNNING = 'The local Supabase stack is not running. Start it with: npm run stack:start';

/**
 * @param {string} status output of `supabase status -o env`
 * @returns {Record<string, string>}
 */
export function publicValues(status) {
  const printed = parseEnv(status);
  return Object.fromEntries(
    Object.entries(NAMES).map(([from, to]) => {
      const value = printed[from];
      if (!value) throw new Error(NOT_RUNNING);
      return [to, value];
    }),
  );
}

/** Quoted where a bare value would be read back differently, as with "#". */
function envLine(name, value) {
  if (!/[\s#"'`]/.test(value)) return `${name}=${value}`;
  const quote = ['"', "'", '`'].find((mark) => !value.includes(mark)) ?? '"';
  return `${name}=${quote}${value}${quote}`;
}

/**
 * Lines that already say the right thing stay byte for byte, however they are written: only
 * what is missing or has another value is added at the end.
 *
 * @param {string} current content of the file, empty if there is none
 * @param {Record<string, string>} values
 */
export function mergeEnvFile(current, values) {
  const parsed = parseEnv(current);
  const changed = Object.entries(values).filter(([name, value]) => parsed[name] !== value);
  if (changed.length === 0) return current;
  const names = new Set(changed.map(([name]) => name));
  const kept = current
    .replace(/\n$/, '')
    .split('\n')
    .filter(
      (line) =>
        !names.has(
          line
            .split('=')[0]
            .replace(/^\s*export\s+/, '')
            .trim(),
        ),
    );
  const added = changed.map(([name, value]) => envLine(name, value));
  return [...(current ? kept : []), ...added].join('\n') + '\n';
}

/**
 * The webhook settings. What is there is kept: a new secret would lock out a running stack.
 *
 * @param {string} functionsFile content of the function's env file
 * @param {string} localFile content of .env.local
 */
export function inboundValues(
  functionsFile,
  localFile,
  generate = () => randomBytes(32).toString('hex'),
) {
  const current = parseEnv(functionsFile);
  return {
    INBOUND_HMAC_SECRET:
      current.INBOUND_HMAC_SECRET || parseEnv(localFile).INBOUND_HMAC_SECRET || generate(),
    INBOUND_COMPANY_SLUG: current.INBOUND_COMPANY_SLUG || COMPANY_SLUG,
    CLIENT_IP_HEADER: current.CLIENT_IP_HEADER || CLIENT_IP_HEADER,
  };
}

/**
 * Payments against stripe-mock with made-up secrets, and what is there is kept. A key that is
 * used without a mock address is a developer's own test key: no mock setting is added to it.
 *
 * @param {string} functionsFile content of the function's env file
 * @param {string} localFile content of .env.local
 */
export function stripeValues(
  functionsFile,
  localFile,
  generate = () => randomBytes(32).toString('hex'),
) {
  const local = parseEnv(localFile);
  const webhookSecret =
    parseEnv(functionsFile).STRIPE_WEBHOOK_SECRET ||
    local.STRIPE_WEBHOOK_SECRET ||
    `whsec_${generate()}`;
  const ownKey = Boolean(local.STRIPE_SECRET_KEY) && !local.STRIPE_API_HOST;
  const mock = {
    STRIPE_SECRET_KEY: local.STRIPE_SECRET_KEY || ['sk', 'test', generate()].join('_'),
    STRIPE_API_HOST: local.STRIPE_API_HOST || '127.0.0.1',
    STRIPE_API_PORT: local.STRIPE_API_PORT || '12111',
    STRIPE_API_PROTOCOL: local.STRIPE_API_PROTOCOL || 'http',
  };
  return {
    local: {
      ...(ownKey ? {} : mock),
      STRIPE_CURRENCY: local.STRIPE_CURRENCY || 'eur',
      APP_URL: local.APP_URL || 'http://localhost:3100',
      STRIPE_WEBHOOK_SECRET: webhookSecret,
    },
    functions: { STRIPE_WEBHOOK_SECRET: webhookSecret },
  };
}

/** @param {string} file */
function readOptional(file) {
  return readFile(file, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
}

/**
 * @param {string} file
 * @param {Record<string, string>} values
 */
async function writeEnvFile(file, values) {
  await writeFile(file, mergeEnvFile(await readOptional(file), values), { mode: 0o600 });
  await chmod(file, 0o600);
  console.log(`Wrote ${Object.keys(values).join(', ')} to ${file}`);
}

function readStatus() {
  try {
    // stderr is dropped: the CLI's own message is about containers, not about what to do.
    return execFileSync('supabase', ['status', '-o', 'env'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch (error) {
    throw new Error(NOT_RUNNING, { cause: error });
  }
}

async function main() {
  const functionsOnly = process.argv.includes('--function-secrets');
  const values = functionsOnly ? {} : publicValues(readStatus());
  const functionsFile = await readOptional(FUNCTIONS_FILE);
  const localFile = await readOptional(FILE);
  const inbound = inboundValues(functionsFile, localFile);
  const stripe = stripeValues(functionsFile, localFile);
  await writeEnvFile(FUNCTIONS_FILE, { ...inbound, ...stripe.functions });
  if (functionsOnly) return;
  await writeEnvFile(FILE, {
    ...values,
    INBOUND_HMAC_SECRET: inbound.INBOUND_HMAC_SECRET,
    ...stripe.local,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  await main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
