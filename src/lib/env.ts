// Server only. These are read while the app runs, never at build time, so one image works on
// any server; a client component gets them as props. None of the names may start with
// NEXT_PUBLIC_, which Next would replace with the value of the build.
import { z } from 'zod';

export type SupabaseConfig = { url: string; publishableKey: string };

export class NotConfiguredError extends Error {
  constructor() {
    super('Supabase is not configured');
    this.name = 'NotConfiguredError';
  }
}

const urlSchema = z.url({ protocol: /^https?$/ });

// On globalThis: the proxy and the pages are bundled apart, each with a copy of this module.
const REPORTED = Symbol.for('fixwell.env.reported');
const globals = globalThis as { [REPORTED]?: Set<string> };

/** Once per process: this is asked on every request. Values can end up in logs, so none is. */
function report(name: string, problem: 'malformed' | 'missing'): void {
  const reported = (globals[REPORTED] ??= new Set());
  if (reported.has(name)) return;
  reported.add(name);
  const effect = name === 'HUB_ORIGIN' ? 'using the default' : 'running as not configured';
  console.error(`Environment variable ${name} is ${problem}: ${effect}`);
}

/** Null when a value is missing or unusable. The app then serves what needs no database. */
export function supabaseConfig(): SupabaseConfig | null {
  const url = process.env.SUPABASE_URL;
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  // Neither one set is a server that is not connected yet; one of the two is a mistake.
  if (!url && publishableKey) report('SUPABASE_URL', 'missing');
  if (url && !publishableKey) report('SUPABASE_PUBLISHABLE_KEY', 'missing');
  if (url && !urlSchema.safeParse(url).success) {
    report('SUPABASE_URL', 'malformed');
    return null;
  }
  return url && publishableKey ? { url, publishableKey } : null;
}

const DEFAULT_HUB_ORIGIN = 'https://fixwelldemo.com';

/** The one other origin that may read the public run log. */
export function hubOrigin(): string {
  const value = process.env.HUB_ORIGIN;
  if (!value) return DEFAULT_HUB_ORIGIN;
  if (urlSchema.safeParse(value).success) return new URL(value).origin;
  report('HUB_ORIGIN', 'malformed');
  return DEFAULT_HUB_ORIGIN;
}

/** For code that is only reached with a signed-in user, so with a configured server. */
export function requireSupabaseConfig(): SupabaseConfig {
  const config = supabaseConfig();
  if (!config) throw new NotConfiguredError();
  return config;
}
