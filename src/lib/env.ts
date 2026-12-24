import { z } from 'zod';

// One schema per variable, not z.object(): zod's object parser probes for eval, which
// the Content-Security-Policy reports as a violation in the browser.
const schemas = {
  NEXT_PUBLIC_SUPABASE_URL: z.url({ protocol: /^https?$/ }),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(1),
};

function parse(name: keyof typeof schemas, value: string | undefined): string {
  const result = schemas[name].safeParse(value);
  // The value stays out of the message: it can end up in logs.
  if (!result.success) throw new Error(`Environment variable ${name} is missing or malformed`);
  return result.data;
}

/**
 * Validated on first use, so a build does not need the values. Each `process.env.X`
 * is written out in full: that is what Next replaces in the browser bundle.
 */
export const publicEnv = {
  get NEXT_PUBLIC_SUPABASE_URL(): string {
    return parse('NEXT_PUBLIC_SUPABASE_URL', process.env.NEXT_PUBLIC_SUPABASE_URL);
  },
  get NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY(): string {
    return parse(
      'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    );
  },
};
