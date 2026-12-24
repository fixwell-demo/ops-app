'use server';

// The public isolation check: anyone may run it, without signing in. The server signs in as the
// two demo managers, each on a client of its own that lives in memory, so the visitor's cookies
// are neither read nor written. The database does the counting under that manager's row-level
// security and writes the run log itself; nothing is counted or logged here.
import { headers } from 'next/headers';
import { z } from 'zod';
import { DEMO_COMPANIES, DEMO_PASSWORD } from '@/lib/auth/demo-logins';
import { signInAttempts } from '@/lib/auth/sign-in-attempts';
import { clientAddress } from '@/lib/client-address';
import { supabaseConfig, type SupabaseConfig } from '@/lib/env';
import { createRateLimiter } from '@/lib/rate-limit';
import { createAnonymousClient } from '@/lib/supabase/anonymous';

const countsSchema = z.object({
  inquiries: z.number().int().min(0),
  jobs: z.number().int().min(0),
  drafts: z.number().int().min(0),
});
const resultSchema = z.object({ own: countsSchema, other: countsSchema });

export type Counts = z.infer<typeof resultSchema>;

export type CompanyCheck = {
  company: string;
  otherCompany: string;
  /** Null when the company was checked moments ago and this server does not hold the numbers. */
  result: { counts: Counts; checkedAt: string } | null;
};

export type CheckState = { ok: true; checks: CompanyCheck[] } | { ok: false; error: string };

const CACHE_MS = 60_000;
/** The database ran this company's check less than a minute ago. */
const TOO_SOON = 'P0005';
const SIGN_IN_KEY = 'isolation-check';

const limiter = createRateLimiter({ limit: 5, windowMs: 60_000, now: () => Date.now() });

/** The last run, whatever came of it: at most one is started a minute. */
let cached: { until: number; state: Promise<CheckState> } | null = null;
const held = new Map<string, NonNullable<CompanyCheck['result']>>();

/** A step that failed, by its code alone: messages can quote what was sent. */
class Failed extends Error {}

async function checkAs(config: SupabaseConfig, email: string): Promise<CompanyCheck['result']> {
  if (!signInAttempts.check(SIGN_IN_KEY).allowed) throw new Failed('sign-in budget spent');
  const supabase = createAnonymousClient(config);
  const { error: refused } = await supabase.auth.signInWithPassword({
    email,
    password: DEMO_PASSWORD,
  });
  if (refused) throw new Failed(`sign-in ${refused.code ?? refused.status}`);

  try {
    const { data, error } = await supabase.rpc('run_isolation_check');
    if (error?.code === TOO_SOON) return held.get(email) ?? null;
    if (error) throw new Failed(`check ${error.code}`);
    const counts = resultSchema.safeParse(data);
    if (!counts.success) throw new Failed('bad_counts');
    const result = { counts: counts.data, checkedAt: new Date().toISOString() };
    held.set(email, result);
    return result;
  } finally {
    // This session only: the default would sign out every visitor using the same login.
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    if (error) console.error('Sign out after the isolation check failed');
  }
}

async function runChecks(config: SupabaseConfig): Promise<CheckState> {
  try {
    const checks: CompanyCheck[] = [];
    for (const company of DEMO_COMPANIES) {
      const manager = company.accounts.find((account) => account.role === 'Manager');
      const other = DEMO_COMPANIES.find((candidate) => candidate !== company);
      if (!manager || !other) throw new Failed('no demo manager');
      checks.push({
        company: company.name,
        otherCompany: other.name,
        result: await checkAs(config, manager.email),
      });
    }
    return { ok: true, checks };
  } catch (error) {
    const code =
      error instanceof Failed ? error.message : error instanceof Error ? error.name : 'unknown';
    console.error(`Isolation check failed: ${code}`);
    return { ok: false, error: 'The check could not be run just now. Try again in a minute.' };
  }
}

export async function runIsolationCheck(): Promise<CheckState> {
  const config = supabaseConfig();
  if (!config) return { ok: false, error: "The demo's database is not connected yet." };
  if (!limiter.check(clientAddress(await headers())).allowed) {
    return { ok: false, error: 'Too many runs from your address. Try again in a minute.' };
  }

  if (!cached || Date.now() >= cached.until) {
    const run = { until: Infinity, state: runChecks(config) };
    cached = run;
    // Counted from the end of the run: the database's own minute started before that.
    void run.state.then(() => {
      run.until = Date.now() + CACHE_MS;
    });
  }
  return cached.state;
}
