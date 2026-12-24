/**
 * POST /functions/v1/stripe-webhook. The order is fixed: method, size, signature, and only then
 * the content. Nothing from an unverified request is parsed, logged or stored.
 *
 * The limiter only decides between 400 and 429 for a request that failed verification: a
 * verified event is never turned away for what others sent.
 */
import { z } from 'zod';
import { readBody } from '../_shared/read-body.ts';
import { callerAddress, type RefusedLimiter } from '../_shared/refused-limiter.ts';

// Stripe's events are a few kilobytes.
const MAX_BODY_BYTES = 64 * 1024;
/** Outcomes of `apply_stripe_event` that somebody should look at. */
const WARNINGS = ['mismatch', 'out_of_order'];

/** What is read of a verified event. The object itself is judged by the database. */
const eventSchema = z.object({
  id: z.string(),
  type: z.string(),
  account: z.string().nullish(),
  livemode: z.boolean(),
  data: z.object({ object: z.record(z.string(), z.json()) }),
});

type Json = z.infer<typeof eventSchema>['data']['object'];

/** Arguments of `public.apply_stripe_event`. */
export type ApplyArgs = {
  p_event_id: string;
  p_type: string;
  /** The connected account the event is of, null for one of the platform. */
  p_account: string | null;
  p_livemode: boolean;
  p_object: Json;
};

export type LogEntry = {
  level: 'info' | 'warn';
  /** Id and type of the event, only once it is verified. */
  event?: string;
  type?: string;
  outcome: string;
  status: number;
  ms: number;
  /** SQLSTATE of a failed database call, or what else went wrong. */
  code?: string;
  /** Name of a missing environment variable. */
  missing?: string;
};

export type HandlerDeps = {
  config: { ok: true; secrets: string[]; clientIpHeader?: string } | { ok: false; missing: string };
  /** The event, or a rejection when the signature is not that of the secret. */
  verify: (rawBody: Uint8Array, signatureHeader: string, secret: string) => Promise<unknown>;
  applyEvent: (
    args: ApplyArgs,
  ) => Promise<{ data: string | null; error: { code?: string } | null }>;
  /** Starts the delivery of waiting outbound events, without being waited for. */
  deliver: () => void;
  limiter: RefusedLimiter;
  log: (entry: LogEntry) => void;
  now: () => number;
};

type Result = {
  status: number;
  body: Record<string, string | boolean>;
  outcome: string;
  event?: string;
  type?: string;
  code?: string;
  missing?: string;
};

const fail = (status: number, error: string, outcome = error): Result => ({
  status,
  body: { error },
  outcome,
});
const unavailable = (outcome: string) => fail(503, 'unavailable', outcome);

/** Wrapped, so that an event that is nothing is told apart from no event. */
async function verified(
  deps: HandlerDeps,
  rawBody: Uint8Array,
  header: string,
  secrets: string[],
): Promise<{ event: unknown } | null> {
  for (const secret of secrets) {
    try {
      return { event: await deps.verify(rawBody, header, secret) };
    } catch {
      // The SDK's message quotes the request, so it goes nowhere.
    }
  }
  return null;
}

async function receive(request: Request, deps: HandlerDeps): Promise<Result> {
  if (request.method !== 'POST') return fail(405, 'method_not_allowed');
  const body = await readBody(request, MAX_BODY_BYTES);
  if (body === null) return fail(413, 'payload_too_large');

  const { config, limiter } = deps;
  if (!config.ok) return { ...unavailable('not_configured'), missing: config.missing };
  const header = request.headers.get('stripe-signature') ?? '';
  const signed = await verified(deps, body, header, config.secrets);
  if (!signed) {
    const caller = callerAddress(request.headers, config.clientIpHeader);
    const blocked = limiter.isBlocked(caller);
    limiter.record(caller);
    return blocked ? fail(429, 'too_many_requests') : fail(400, 'invalid_signature');
  }

  const parsed = eventSchema.safeParse(signed.event);
  if (!parsed.success) return fail(400, 'invalid_event');
  const { id, type, account, livemode, data } = parsed.data;
  const named = { event: id, type };

  const applied = await deps
    .applyEvent({
      p_event_id: id,
      p_type: type,
      p_account: account ?? null,
      p_livemode: livemode,
      p_object: data.object,
    })
    // An error's message may quote the event.
    .catch(() => ({ data: null, error: { code: 'unreachable' } }));
  // Stripe sends it again.
  if (applied.error || !applied.data) {
    return { ...unavailable('database_error'), ...named, code: applied.error?.code };
  }

  // 200 whatever became of it: what will never apply must not be sent again.
  const outcome = applied.data;
  const result: Result = { status: 200, body: { received: true, outcome }, outcome, ...named };
  // Whatever the outcome: there is no scheduled drain, so every verified event is also the next
  // try for a delivery that failed. The answer does not wait for it.
  try {
    deps.deliver();
  } catch {
    return { ...result, code: 'delivery_not_started' };
  }
  return result;
}

export function createHandler(deps: HandlerDeps): (request: Request) => Promise<Response> {
  return async (request) => {
    const started = deps.now();
    const { status, body, outcome, event, type, code, missing } = await receive(
      request,
      deps,
    ).catch(() => unavailable('unexpected_error'));
    deps.log({
      level: status >= 500 || code || WARNINGS.includes(outcome) ? 'warn' : 'info',
      ...(event ? { event, type } : {}),
      outcome,
      status,
      ms: deps.now() - started,
      ...(code ? { code } : {}),
      ...(missing ? { missing } : {}),
    });
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  };
}
