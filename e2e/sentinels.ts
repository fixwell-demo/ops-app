import { readFileSync } from 'node:fs';
import { SERVER_ONLY_ENV } from '../scripts/check-bundle-secrets.mjs';

// Stand-ins for the server-only secrets, read from the verify:bundle script so that the two
// checks cannot drift apart.
const { scripts } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { scripts: Record<string, string> };

// Only the server-only ones: that script also builds with made-up Supabase settings, which
// would stop the server under test from reaching the local stack.
export const SENTINEL_ENV: Record<string, string> = Object.fromEntries(
  [...scripts['verify:bundle'].matchAll(/\b([A-Z][A-Z0-9_]+)=(bundle-check-sentinel-[\w-]+)/g)]
    .filter(([, name]) => SERVER_ONLY_ENV.includes(name))
    .map(([, name, value]) => [name, value]),
);

if (Object.keys(SENTINEL_ENV).length === 0) {
  throw new Error('No sentinel values found in the verify:bundle script');
}
