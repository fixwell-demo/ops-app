// Writes the public Supabase settings of the running local stack to .env.local.
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';

const FILE = '.env.local';

// Name printed by `supabase status -o env` -> name the app reads. Public values only.
const NAMES = {
  API_URL: 'NEXT_PUBLIC_SUPABASE_URL',
  PUBLISHABLE_KEY: 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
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

/**
 * @param {string} current content of the file, empty if there is none
 * @param {Record<string, string>} values
 */
export function mergeEnvFile(current, values) {
  const kept = current
    .split('\n')
    .filter((line) => line !== '' && !Object.hasOwn(values, line.split('=')[0].trim()));
  const added = Object.entries(values).map(([name, value]) => `${name}=${value}`);
  return [...kept, ...added].join('\n') + '\n';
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
  const values = publicValues(readStatus());
  const current = await readFile(FILE, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  await writeFile(FILE, mergeEnvFile(current, values), { mode: 0o600 });
  await chmod(FILE, 0o600);
  console.log(`Wrote ${Object.keys(values).join(', ')} to ${FILE}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  await main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
