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
const reported = new Set<string>();

/** Once per process: this is asked on every request. The value can end up in logs, so never it. */
function reportMalformed(name: string): void {
  if (reported.has(name)) return;
  reported.add(name);
  console.error(`Environment variable ${name} is malformed: running as not configured`);
}

/** Null when a value is missing or unusable. The app then serves what needs no database. */
export function supabaseConfig(): SupabaseConfig | null {
  const url = process.env.SUPABASE_URL;
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (url && !urlSchema.safeParse(url).success) {
    reportMalformed('SUPABASE_URL');
    return null;
  }
  return url && publishableKey ? { url, publishableKey } : null;
}

/** For code that is only reached with a signed-in user, so with a configured server. */
export function requireSupabaseConfig(): SupabaseConfig {
  const config = supabaseConfig();
  if (!config) throw new NotConfiguredError();
  return config;
}
