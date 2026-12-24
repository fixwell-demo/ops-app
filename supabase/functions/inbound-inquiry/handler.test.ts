import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../../../src/lib/database.types';
import { createRefusedLimiter } from '../_shared/refused-limiter.ts';
import { sign } from '../_shared/signature.ts';
import { createHandler, type HandlerDeps, type IngestArgs } from './handler.ts';

const SECRET = 'test-secret-not-real';
const NOW_MS = 1_800_000_000_000;
const NOW = String(NOW_MS / 1000);
const INQUIRY_ID = '0f0e0d0c-0000-4000-8000-0000000000aa';
const DELIVERY = '0f0e0d0c-0000-4000-8000-0000000000dd';

const EVENT = {
  id: '0f0e0d0c-0000-4000-8000-000000000001',
  type: 'inquiry.created',
  version: 1,
  occurred_at: '2026-12-24T09:30:00Z',
  source: 'website',
  data: {
    inquiry_id: 4211,
    name: 'Avery Pemberton',
    email: 'avery@example.com',
    phone: '555-0134',
    service: 'plumbing',
    message: 'The kitchen tap drips.',
    postcode: 'NB1 2AB',
    consent: true,
    page_url: 'https://site.example.com/contact',
  },
};

afterEach(() => {
  vi.restoreAllMocks();
});

function setup(over: Partial<HandlerDeps> = {}) {
  const ingest = vi.fn<HandlerDeps['ingest']>(async () => ({
    data: [{ inquiry_id: INQUIRY_ID, duplicate: false }],
    error: null,
  }));
  const log = vi.fn<HandlerDeps['log']>();
  const handler = createHandler({
    config: { ok: true, secret: SECRET, companySlug: 'fixwell' },
    ingest,
    log,
    limiter: createRefusedLimiter({ now: () => NOW_MS }),
    now: () => NOW_MS,
    ...over,
  });
  return { handler, ingest, log };
}

type RequestOptions = {
  body?: string | Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>;
  method?: string;
  headers?: Record<string, string | null>;
  timestamp?: string;
  secret?: string;
};

async function request(options: RequestOptions = {}) {
  const { body = JSON.stringify(EVENT), method = 'POST', timestamp = NOW } = options;
  const raw =
    body instanceof ReadableStream
      ? null
      : typeof body === 'string'
        ? new TextEncoder().encode(body)
        : body;
  const headers = new Headers({
    'content-type': 'application/json',
    'x-fixwell-event': 'inquiry.created',
    'x-fixwell-delivery': DELIVERY,
    'x-fixwell-timestamp': timestamp,
    'x-fixwell-signature': raw ? await sign(options.secret ?? SECRET, timestamp, raw) : 'sha256=0',
  });
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value === null) headers.delete(name);
    else headers.set(name, value);
  }
  const hasBody = method !== 'GET' && method !== 'HEAD';
  return new Request('http://localhost/functions/v1/inbound-inquiry', {
    method,
    headers,
    ...(hasBody ? { body, duplex: 'half' } : {}),
  } as RequestInit);
}

async function expectResponse(response: Response, status: number, body: object) {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual(body);
  expect(response.headers.get('content-type')).toBe('application/json');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect([...response.headers.keys()].filter((k) => k.startsWith('access-control'))).toEqual([]);
}

const UNAUTHORIZED = { error: 'unauthorized' };
const INVALID = { error: 'invalid_payload' };
const UNAVAILABLE = { error: 'unavailable' };
const TOO_LARGE = { error: 'payload_too_large' };
const big = 'x'.repeat(32_769);

describe('a signed event', () => {
  it('is accepted with one database call', async () => {
    const { handler, ingest } = setup();

    await expectResponse(await handler(await request()), 202, {
      status: 'accepted',
      inquiry_id: INQUIRY_ID,
    });

    expect(ingest).toHaveBeenCalledTimes(1);
    const args: Database['public']['Functions']['ingest_inquiry_event']['Args'] =
      ingest.mock.calls[0][0];
    expect(args).toEqual({
      p_company_slug: 'fixwell',
      p_event_id: EVENT.id,
      p_type: 'inquiry.created',
      p_source: 'website',
      p_inquiry: {
        source: 'form',
        service_type: 'plumbing',
        customer_name: 'Avery Pemberton',
        customer_email: 'avery@example.com',
        customer_phone: '555-0134',
        message: 'The kitchen tap drips.\n\nPostcode: NB1 2AB',
      },
      p_summary: { name: 'A*** P***', email: 'a***@e***.com', service: 'plumbing' },
      p_duration_ms: 0,
    } satisfies IngestArgs);
  });

  // The clock is read when handling starts and again just before the database call.
  it.each([
    [42.4, 42],
    [-5, 0],
    [700_000, 600_000],
  ])('passes the time taken to the database: %i ms as %i', async (taken, passed) => {
    let reads = 0;
    const { handler, ingest } = setup({ now: () => NOW_MS + (reads++ > 1 ? taken : 0) });

    await handler(await request());

    expect(ingest.mock.calls[0][0].p_duration_ms).toBe(passed);
  });

  it('is verified against the bytes sent, not a re-serialisation', async () => {
    const { handler } = setup();

    const response = await handler(await request({ body: JSON.stringify(EVENT, null, 4) + '\n' }));

    expect(response.status).toBe(202);
  });

  it.each([INQUIRY_ID, null])('answers a repeat with 200 and the id %j', async (id) => {
    const { handler } = setup({
      ingest: async () => ({ data: [{ inquiry_id: id, duplicate: true }], error: null }),
    });

    await expectResponse(await handler(await request()), 200, {
      status: 'duplicate',
      inquiry_id: id,
    });
  });

  it('sends an empty phone as null', async () => {
    const { handler, ingest } = setup();
    const body = JSON.stringify({ ...EVENT, data: { ...EVENT.data, phone: '' } });

    await handler(await request({ body }));

    expect(ingest.mock.calls[0][0].p_inquiry.customer_phone).toBeNull();
  });
});

// A PHP sender escapes all non-ASCII text, which makes an emoji 12 bytes long.
it('accepts 2000 emoji sent as \\u escapes', async () => {
  const { handler, ingest } = setup();
  const message = '\u{1F600}'.repeat(2000);
  const body = JSON.stringify({ ...EVENT, data: { ...EVENT.data, message } }).replace(
    /[^\x20-\x7e]/g,
    (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
  expect(body.length).toBeGreaterThan(24_000);

  expect((await handler(await request({ body }))).status).toBe(202);

  expect(ingest.mock.calls[0][0].p_inquiry.message).toContain(message);
});

describe('refusals', () => {
  it.each(['GET', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'])('answers %s with 405', async (method) => {
    const { handler, ingest } = setup();

    await expectResponse(await handler(await request({ method })), 405, {
      error: 'method_not_allowed',
    });
    expect(ingest).not.toHaveBeenCalled();
  });

  it('answers HEAD with 405', async () => {
    const { handler } = setup();

    expect((await handler(await request({ method: 'HEAD' }))).status).toBe(405);
  });

  it('refuses a declared length over the cap without reading', async () => {
    const { handler } = setup();
    const req = await request({ headers: { 'content-length': '32769' } });

    await expectResponse(await handler(req), 413, TOO_LARGE);
    expect(req.bodyUsed).toBe(false);
  });

  it.each([null, '10'])('caps the stream when Content-Length is %j', async (length) => {
    const { handler, ingest } = setup();
    let pulled = 0;
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(4096));
      },
      cancel() {
        cancelled = true;
      },
    });
    const req = await request({ body: endless, headers: { 'content-length': length } });

    await expectResponse(await handler(req), 413, TOO_LARGE);

    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(12);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('accepts a body of exactly 32 KiB', async () => {
    const { handler } = setup();
    const body = JSON.stringify(EVENT).padEnd(32_768, ' ');

    expect((await handler(await request({ body }))).status).toBe(202);
  });

  it('answers an unsigned oversized body with 413, not 401', async () => {
    const { handler } = setup();
    const req = await request({
      body: big,
      headers: { 'x-fixwell-signature': null, 'x-fixwell-timestamp': null },
    });

    await expectResponse(await handler(req), 413, TOO_LARGE);
  });

  const stale = String(Number(NOW) - 301);
  it.each<[string, RequestOptions]>([
    ['no signature', { headers: { 'x-fixwell-signature': null } }],
    ['no timestamp', { headers: { 'x-fixwell-timestamp': null } }],
    ['a malformed signature', { headers: { 'x-fixwell-signature': 'sha256=abc' } }],
    ['a malformed timestamp', { headers: { 'x-fixwell-timestamp': 'now' } }],
    ['another secret', { secret: 'other-secret-not-real' }],
    ['a stale timestamp', { timestamp: stale }],
    ['no body at all', { method: 'POST', body: '', headers: { 'x-fixwell-signature': null } }],
  ])('answers 401 for %s, before any parsing', async (_name, options) => {
    const { handler, ingest } = setup();
    const req = await request(options);
    const parse = vi.spyOn(JSON, 'parse');

    const response = await handler(req);

    expect(parse).not.toHaveBeenCalled();
    parse.mockRestore();
    await expectResponse(response, 401, UNAUTHORIZED);
    expect(ingest).not.toHaveBeenCalled();
  });

  it.each<[string, RequestOptions]>([
    ['another event name', { headers: { 'x-fixwell-event': 'order.created' } }],
    ['no event name', { headers: { 'x-fixwell-event': null } }],
    ['a body that is not JSON', { body: '{"id":' }],
    ['a body that is not UTF-8', { body: new Uint8Array([0x22, 0xff, 0x22]) }],
    ['an empty body', { body: '' }],
    ['a body that fails the schema', { body: '{"type":"inquiry.created"}' }],
    [
      'missing consent',
      { body: JSON.stringify({ ...EVENT, data: { ...EVENT.data, consent: false } }) },
    ],
  ])('answers 422 for %s', async (_name, options) => {
    const { handler, ingest } = setup();

    await expectResponse(await handler(await request(options)), 422, INVALID);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('never echoes the input', async () => {
    const { handler } = setup();
    const body = JSON.stringify({ ...EVENT, unexpected: 'echo-me' });

    const text = await (await handler(await request({ body }))).text();

    expect(text).toBe('{"error":"invalid_payload"}');
  });
});

describe('database failures', () => {
  it.each([
    ['P0002', 503, UNAVAILABLE],
    ['23514', 422, INVALID],
    ['23502', 422, INVALID],
    ['22P02', 422, INVALID],
    ['22P05', 422, INVALID],
    ['40001', 503, UNAVAILABLE],
    ['23503', 503, UNAVAILABLE],
    ['42501', 503, UNAVAILABLE],
    ['', 503, UNAVAILABLE],
  ])('maps the error %j to %i', async (code, status, body) => {
    const { handler, log } = setup({
      ingest: async () => ({ data: null, error: { code } }),
    });

    await expectResponse(await handler(await request()), status, body);
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ status }));
  });

  it('answers 409 for an event id of another company', async () => {
    const { handler, log } = setup({
      ingest: async () => ({
        data: null,
        error: { code: '23505', message: 'event id belongs to another company' },
      }),
    });

    await expectResponse(await handler(await request()), 409, { error: 'conflict' });
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'event_company_conflict', status: 409 }),
    );
  });

  it('answers 503 for any other unique violation', async () => {
    const { handler } = setup({
      ingest: async () => ({ data: null, error: { code: '23505', message: 'duplicate key' } }),
    });

    await expectResponse(await handler(await request()), 503, UNAVAILABLE);
  });

  it('answers 503 when the call throws', async () => {
    const { handler } = setup({
      ingest: async () => {
        throw new Error('connection refused');
      },
    });

    await expectResponse(await handler(await request()), 503, UNAVAILABLE);
  });

  it('answers 503 when no row comes back', async () => {
    const { handler } = setup({ ingest: async () => ({ data: [], error: null }) });

    await expectResponse(await handler(await request()), 503, UNAVAILABLE);
  });

  // The sender tries again later, after the nightly reset.
  it('answers 503 and logs company_limit for a company at its demo limit', async () => {
    const { handler, log } = setup({
      ingest: async () => ({
        data: null,
        error: { code: 'P0009', message: 'this company has reached its demo limit' },
      }),
    });

    await expectResponse(await handler(await request()), 503, UNAVAILABLE);
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'company_limit', status: 503, code: 'P0009' }),
    );
  });

  it('logs an unknown company as such', async () => {
    const { handler, log } = setup({
      ingest: async () => ({ data: null, error: { code: 'P0002' } }),
    });

    await handler(await request());

    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'unknown_company', code: 'P0002' }),
    );
  });
});

describe('missing configuration', () => {
  it('answers 503, names the variable and verifies nothing', async () => {
    const { handler, ingest, log } = setup({
      config: { ok: false, missing: 'INBOUND_HMAC_SECRET' },
    });

    await expectResponse(await handler(await request()), 503, UNAVAILABLE);

    expect(ingest).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'not_configured', missing: 'INBOUND_HMAC_SECRET' }),
    );
  });
});

describe('the limiter for refused requests', () => {
  const from = (address: string): RequestOptions => ({
    headers: { 'x-forwarded-for': address },
  });
  const unsigned = (address: string): RequestOptions => ({
    headers: { 'x-forwarded-for': address, 'x-fixwell-signature': null },
  });

  it('answers the eleventh refused request of a caller with 429', async () => {
    const { handler, ingest } = setup();
    for (let i = 0; i < 5; i++) {
      expect((await handler(await request(unsigned('203.0.113.7')))).status).toBe(401);
      const tooLarge = { body: big, ...from('203.0.113.7') };
      expect((await handler(await request(tooLarge))).status).toBe(413);
    }

    const tooMany = { error: 'too_many_requests' };
    await expectResponse(await handler(await request(unsigned('203.0.113.7'))), 429, tooMany);
    const tooLarge = { body: big, ...from('203.0.113.7') };
    await expectResponse(await handler(await request(tooLarge)), 429, tooMany);

    expect(ingest).not.toHaveBeenCalled();
    expect((await handler(await request(unsigned('203.0.113.8')))).status).toBe(401);
  });

  // Callers share keys (a gateway, NAT, no address at all), so refusals must not lock out
  // the sender that holds the secret.
  it('never refuses a correctly signed delivery', async () => {
    const { handler } = setup();
    for (let i = 0; i < 20; i++) await handler(await request(unsigned('203.0.113.7')));

    expect((await handler(await request(from('203.0.113.7')))).status).toBe(202);
    const invalidSigned = await request({ body: '{}', ...from('203.0.113.7') });
    expect((await handler(invalidSigned)).status).toBe(422);
  });

  it('does not count accepted, invalid or wrong-method requests', async () => {
    const { handler } = setup();
    for (let i = 0; i < 11; i++) {
      await handler(await request(from('203.0.113.7')));
      await handler(await request({ body: '{}', ...from('203.0.113.7') }));
      await handler(await request({ method: 'GET', ...from('203.0.113.7') }));
    }

    expect((await handler(await request(from('203.0.113.7')))).status).toBe(202);
  });

  it('lets the caller back after the window', async () => {
    let at = NOW_MS;
    const { handler } = setup({
      now: () => at,
      limiter: createRefusedLimiter({ now: () => at }),
    });
    for (let i = 0; i < 10; i++) await handler(await request(unsigned('203.0.113.7')));
    expect((await handler(await request(unsigned('203.0.113.7')))).status).toBe(429);

    at += 60_000;

    expect((await handler(await request(unsigned('203.0.113.7')))).status).toBe(401);
  });
});

describe('logging', () => {
  it('writes one line with the delivery id, outcome, status and duration', async () => {
    const { handler, log } = setup();

    await handler(await request());

    expect(log.mock.calls).toEqual([
      [{ delivery: DELIVERY, outcome: 'accepted', status: 202, ms: 0 }],
    ]);
  });

  it('names the fields that failed the schema, and no values', async () => {
    const { handler, log } = setup();
    const data = { ...EVENT.data, email: 'not an address', consent: false, extra: 'echo-me' };

    await handler(await request({ body: JSON.stringify({ ...EVENT, data }) }));

    expect(log.mock.calls[0][0].fields?.sort()).toEqual(['data', 'data.consent', 'data.email']);
    const written = JSON.stringify(log.mock.calls);
    for (const value of ['not an address', 'echo-me', 'Avery', '555-0134', 'kitchen']) {
      expect(written).not.toContain(value);
    }
  });

  it('leaves out a delivery id that is not a uuid', async () => {
    const { handler, log } = setup();

    await handler(await request({ headers: { 'x-fixwell-delivery': 'avery@example.com' } }));

    expect(log.mock.calls[0][0].delivery).toBeUndefined();
  });

  it('holds nothing from the request body, the signature or the secret', async () => {
    const consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
      vi.spyOn(console, name),
    );
    const { handler, log } = setup();
    const req = await request();
    const signature = req.headers.get('x-fixwell-signature') as string;

    await handler(req);

    const written = JSON.stringify(log.mock.calls);
    const values = [...Object.values(EVENT.data), EVENT.occurred_at, signature, SECRET];
    for (const value of values.filter((v) => typeof v === 'string' || v === 4211)) {
      expect(written).not.toContain(String(value));
    }
    for (const spy of consoles) expect(spy).not.toHaveBeenCalled();
  });
});
