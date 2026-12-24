import { realpathSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SERVER_ONLY_ENV = [
  'SUPABASE_SECRET_KEY',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'INBOUND_HMAC_SECRET',
];

// Read by the server while it runs, so no part of the build output may hold them: not the
// client bundle and not the server's own files. verify:bundle builds with made-up values.
export const RUNTIME_ENV = ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY'];

// Shorter values would match ordinary code by chance.
const MIN_SECRET_LENGTH = 8;
const BUILD_DIR = '.next';
const BUNDLE_DIR = join(BUILD_DIR, 'static');
// A copy of the manifest, which holds the verify:bundle command and so the made-up values.
const MANIFEST_COPY = join(BUILD_DIR, 'standalone', 'package.json');

/** @param {string} dir */
async function listFiles(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((e) => join(e.parentPath, e.name));
}

/**
 * @param {string[]} files
 * @param {Record<string, string>} secrets
 */
async function scan(files, secrets) {
  const searched = Object.entries(secrets).filter(([, v]) => v.length >= MIN_SECRET_LENGTH);
  /** @type {Array<{ name: string, file: string }>} */
  const leaks = [];
  for (const file of files) {
    const content = await readFile(file);
    for (const [name, value] of searched) {
      if (content.includes(value)) leaks.push({ name, file });
    }
  }
  return leaks;
}

/**
 * @param {string} dir
 * @param {Record<string, string>} secrets variable name to secret value
 * @returns {Promise<Array<{ name: string, file: string }>>} never returns the secret value
 */
export async function findLeaks(dir, secrets) {
  return scan(await listFiles(dir), secrets);
}

/** @param {string[]} names */
function valuesOf(names) {
  /** @type {Record<string, string>} */
  const values = {};
  for (const name of names) {
    const value = process.env[name];
    if (value && value.length >= MIN_SECRET_LENGTH) values[name] = value;
  }
  return values;
}

/** @returns {Promise<number>} process exit code */
async function main() {
  const secrets = valuesOf(SERVER_ONLY_ENV);
  const names = Object.keys(secrets);
  if (names.length === 0) {
    console.error(
      `Bundle check: nothing to check. Set at least one of ${SERVER_ONLY_ENV.join(', ')} ` +
        `to a value of ${MIN_SECRET_LENGTH} characters or more.`,
    );
    return 1;
  }

  const bundle = await stat(BUNDLE_DIR).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!bundle?.isDirectory()) {
    console.error(`Bundle check: ${BUNDLE_DIR} does not exist. Build the app first.`);
    return 1;
  }

  const files = await listFiles(BUNDLE_DIR);
  const leaks = await scan(files, secrets);
  if (leaks.length > 0) {
    console.error('Bundle check failed: server-only values found in the client bundle.');
    for (const { name, file } of leaks) console.error(`  ${name} in ${file}`);
    return 1;
  }

  const runtime = valuesOf(RUNTIME_ENV);
  const output = (await listFiles(BUILD_DIR)).filter((file) => file !== MANIFEST_COPY);
  const baked = await scan(output, runtime);
  if (baked.length > 0) {
    console.error('Bundle check failed: run-time settings were built into the output.');
    for (const { name, file } of baked) console.error(`  ${name} in ${file}`);
    return 1;
  }

  console.log(`Bundle check passed: ${files.length} file(s) checked for ${names.join(', ')}.`);
  const runtimeNames = Object.keys(runtime);
  if (runtimeNames.length > 0) {
    console.log(`Nothing of ${runtimeNames.join(', ')} is built into ${BUILD_DIR}.`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main();
}
