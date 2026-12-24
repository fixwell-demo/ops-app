// The public run log of each demonstrated feature, in the shape of contracts/runs.schema.json.
// The hub reads it from the visitor's browser. Anyone may call it: every text in it was
// composed and masked in the database.
import { z } from 'zod';
import { clientAddress } from '@/lib/client-address';
import { hubOrigin, supabaseConfig } from '@/lib/env';
import { createRateLimiter } from '@/lib/rate-limit';
import { createAnonymousClient } from '@/lib/supabase/anonymous';
import { createReadCache } from './cache';

export const dynamic = 'force-dynamic';

const MAX_RUNS = 50;
const limiter = createRateLimiter({ limit: 60, windowMs: 60_000 });

const skillSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);

const rowsSchema = z.array(
  z.object({
    at: z.iso.datetime({ offset: true }),
    input: z.string(),
    output: z.string(),
    duration_ms: z.number().int().min(0),
    result: z.enum(['ok', 'error']),
  }),
);

type Run = z.infer<typeof rowsSchema>[number];

// The same answer for everyone, so that repeated calls cost the database nothing.
const cache = createReadCache<Run[]>({ ttlMs: 30_000, maxKeys: 50, now: () => Date.now() });

function corsHeaders(request: Request): Record<string, string> {
  const hub = hubOrigin();
  return {
    Vary: 'Origin',
    ...(request.headers.get('origin') === hub ? { 'Access-Control-Allow-Origin': hub } : {}),
  };
}

function json(request: Request, body: unknown, status: number, headers: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders(request), ...headers },
  });
}

/** Null when the log cannot be read. */
async function readRuns(skill: string): Promise<Run[] | null> {
  const unavailable = (code: string): null => {
    console.error(`Run log unavailable: ${code}`);
    return null;
  };
  const config = supabaseConfig();
  if (!config) return unavailable('not_configured');
  try {
    const { data, error } = await createAnonymousClient(config).rpc('demo_runs_for', {
      p_skill: skill,
    });
    if (error) return unavailable(error.code || 'unknown');
    const rows = rowsSchema.safeParse(data);
    if (!rows.success) return unavailable('bad_rows');
    return rows.data
      .slice(0, MAX_RUNS)
      .map((row) => ({ ...row, at: new Date(row.at).toISOString() }));
  } catch (error) {
    return unavailable(error instanceof Error ? error.name : 'unknown');
  }
}

export async function GET(request: Request): Promise<Response> {
  const { allowed, retryAfterSeconds } = limiter.check(clientAddress(request.headers));
  if (!allowed) {
    return json(request, { error: 'too_many_requests' }, 429, {
      'Cache-Control': 'no-store',
      'Retry-After': String(retryAfterSeconds),
    });
  }

  const skill = skillSchema.safeParse(new URL(request.url).searchParams.get('skill'));
  if (!skill.success) {
    return json(request, { error: 'invalid_skill' }, 400, { 'Cache-Control': 'no-store' });
  }

  // An empty list when the log cannot be read: the hub then says that there are no runs.
  // Nobody is to keep that answer.
  const runs = await cache.get(skill.data, () => readRuns(skill.data));
  return json(request, { skill: skill.data, runs: runs ?? [] }, 200, {
    'Cache-Control': runs ? 'public, max-age=30' : 'no-store',
  });
}

export function OPTIONS(request: Request): Response {
  const cors = corsHeaders(request);
  return new Response(null, {
    status: 204,
    headers: {
      Allow: 'GET, OPTIONS',
      ...cors,
      ...('Access-Control-Allow-Origin' in cors
        ? { 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Max-Age': '600' }
        : {}),
    },
  });
}

function methodNotAllowed(): Response {
  return new Response(null, { status: 405, headers: { Allow: 'GET, OPTIONS' } });
}

// HEAD too: left out, Next would answer it by running GET.
export {
  methodNotAllowed as DELETE,
  methodNotAllowed as HEAD,
  methodNotAllowed as PATCH,
  methodNotAllowed as POST,
  methodNotAllowed as PUT,
};
