/**
 * POST /functions/v1/inbound-inquiry. The order is fixed: method, size, signature and
 * timestamp, then parsing. Nothing from an unverified request is parsed or written.
 *
 * The limiter is consulted only for a request that is refused anyway: callers can share a
 * key, so a correctly signed delivery is never turned away for what others sent.
 */
import { inquiryCreatedSchema, toInquiryRow, type InquiryRow } from '../_shared/inquiry-event.ts';
import { maskEmail, maskName } from '../_shared/mask.ts';
import { callerAddress, type RefusedLimiter } from '../_shared/refused-limiter.ts';
import { verifySignature } from '../_shared/signature.ts';

// A contract-valid event can pass 24 KB: a sender may escape an emoji as 12 bytes.
const MAX_BODY_BYTES = 32 * 1024;
const EVENT = 'inquiry.created';
/** The longest time a run is logged with. */
const MAX_DURATION_MS = 600_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Arguments of `public.ingest_inquiry_event`. */
export type IngestArgs = {
  p_company_slug: string;
  p_event_id: string;
  p_type: string;
  p_source: string;
  p_inquiry: InquiryRow;
  p_summary: { name: string; email: string; service: string };
  /** For the run log: the time from the start of handling to this call. */
  p_duration_ms: number;
};

export type LogEntry = {
  delivery: string | undefined;
  outcome: string;
  status: number;
  ms: number;
  /** SQLSTATE of a failed database call. */
  code?: string;
  /** Name of a missing environment variable. */
  missing?: string;
  /** Paths of the fields that failed the schema, never their values. */
  fields?: string[];
};

export type HandlerDeps = {
  config: { ok: true; secret: string; companySlug: string; clientIpHeader?: string } | NotReady;
  ingest: (args: IngestArgs) => Promise<{
    data: { inquiry_id: string | null; duplicate: boolean }[] | null;
    error: { code?: string; message?: string } | null;
  }>;
  limiter: RefusedLimiter;
  log: (entry: LogEntry) => void;
  now: () => number;
};

type NotReady = { ok: false; missing: string };

type Result = {
  status: number;
  body: Record<string, string | null>;
  outcome: string;
  code?: string;
  missing?: string;
  fields?: string[];
};

const fail = (status: number, error: string, outcome = error): Result => ({
  status,
  body: { error },
  outcome,
});
const invalid = () => fail(422, 'invalid_payload');
const unavailable = (outcome: string) => fail(503, 'unavailable', outcome);

/** The body, or null if it is larger than allowed. Never holds much more than the cap. */
async function readBody(request: Request): Promise<Uint8Array | null> {
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Content-Length may be absent or untrue, so the bytes are counted as they arrive.
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  return body;
}

function parseJson(body: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  } catch {
    return undefined;
  }
}

/** A failed database call to a response. */
function databaseFailure({ code, message }: { code?: string; message?: string }): Result {
  // Sending it again cannot succeed, so this is not a 503.
  if (code === '23505' && message === 'event id belongs to another company') {
    return { ...fail(409, 'conflict', 'event_company_conflict'), code };
  }
  // Data the schema let through and the database did not: class 22, not null, check.
  if (code && (code.startsWith('22') || code === '23502' || code === '23514')) {
    return { ...invalid(), outcome: 'rejected_by_database', code };
  }
  // The company is full until the nightly reset: the sender tries again later.
  if (code === 'P0009') return { ...unavailable('company_limit'), code };
  // P0002 is INBOUND_COMPANY_SLUG naming no company: our fault, so the sender should retry.
  const outcome = code === 'P0002' ? 'unknown_company' : 'database_error';
  return { ...unavailable(outcome), code };
}

async function receive(request: Request, deps: HandlerDeps, started: number): Promise<Result> {
  if (request.method !== 'POST') return fail(405, 'method_not_allowed');

  const { config, limiter } = deps;
  const header = config.ok ? config.clientIpHeader : undefined;
  const caller = callerAddress(request.headers, header);
  /** Counts a refusal; a caller that had too many already is told only that. */
  const refuse = (result: Result) => {
    const blocked = limiter.isBlocked(caller);
    limiter.record(caller);
    return blocked ? fail(429, 'too_many_requests') : result;
  };

  const body = await readBody(request);
  if (body === null) return refuse(fail(413, 'payload_too_large'));

  if (!config.ok) return { ...unavailable('not_configured'), missing: config.missing };
  const verification = await verifySignature({
    secret: config.secret,
    timestamp: request.headers.get('x-fixwell-timestamp'),
    signature: request.headers.get('x-fixwell-signature'),
    rawBody: body,
    nowSeconds: Math.floor(deps.now() / 1000),
  });
  if (!verification.ok) {
    return refuse(fail(401, 'unauthorized', `unauthorized_${verification.reason}`));
  }

  if (request.headers.get('x-fixwell-event') !== EVENT) return invalid();
  const parsed = inquiryCreatedSchema.safeParse(parseJson(body));
  if (!parsed.success) {
    // The schema is strict, so every segment of a path is a name of the contract.
    const paths = parsed.error.issues.map((issue) => issue.path.join('.') || '(root)');
    return { ...invalid(), fields: [...new Set(paths)] };
  }

  const event = parsed.data;
  const row = toInquiryRow(event);
  const { data, error } = await deps.ingest({
    p_company_slug: config.companySlug,
    p_event_id: event.id,
    p_type: event.type,
    p_source: event.source,
    p_inquiry: row,
    p_summary: {
      name: maskName(event.data.name),
      email: maskEmail(event.data.email),
      service: row.service_type,
    },
    p_duration_ms: Math.min(Math.max(Math.round(deps.now() - started), 0), MAX_DURATION_MS),
  });
  if (error) return databaseFailure(error);
  const stored = data?.[0];
  if (!stored) return unavailable('database_error');

  // The id is null when a retry arrives after the inquiry was deleted.
  const status = stored.duplicate ? 'duplicate' : 'accepted';
  return {
    status: stored.duplicate ? 200 : 202,
    body: { status, inquiry_id: stored.inquiry_id },
    outcome: status,
  };
}

export function createHandler(deps: HandlerDeps): (request: Request) => Promise<Response> {
  return async (request) => {
    const started = deps.now();
    // An error's message may quote the request, so it is not logged.
    const result = await receive(request, deps, started).catch(() =>
      unavailable('unexpected_error'),
    );
    const delivery = request.headers.get('x-fixwell-delivery') ?? '';
    deps.log({
      delivery: UUID.test(delivery) ? delivery : undefined,
      outcome: result.outcome,
      status: result.status,
      ms: deps.now() - started,
      ...(result.code ? { code: result.code } : {}),
      ...(result.missing ? { missing: result.missing } : {}),
      ...(result.fields ? { fields: result.fields } : {}),
    });
    return new Response(JSON.stringify(result.body), {
      status: result.status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  };
}
