import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { rpc, createAnonymousClient } = vi.hoisted(() => {
  const rpc = vi.fn();
  return { rpc, createAnonymousClient: vi.fn(() => ({ rpc })) };
});
vi.mock('@/lib/supabase/anonymous', () => ({ createAnonymousClient }));

const HUB = 'https://fixwelldemo.com';
const ROW = {
  at: '2026-12-24T10:15:30.123456+00:00',
  input: 'manager of F*** H*** S*** asks for H*** P*** C***’s inquiries, jobs and drafts',
  output: '0 rows, 0 rows, 0 rows; own rows: 8, 8, 6',
  duration_ms: 12,
  result: 'ok',
};

// The limiter and the cache live as long as the module: every test loads its own.
let route: typeof import('./route');
let address = 0;

const call = (
  query = '?skill=supabase-rls',
  { method = 'GET', headers = {} as Record<string, string> } = {},
) => {
  const handler = route[method as 'GET'];
  return handler(
    new Request(`https://app.fixwelldemo.com/demo/runs${query}`, {
      method,
      headers: { 'x-forwarded-for': `203.0.113.${address}`, ...headers },
    }),
  );
};

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-12-24T10:00:00Z') });
  vi.resetModules();
  address += 1;
  rpc.mockReset().mockResolvedValue({ data: [ROW], error: null });
  createAnonymousClient.mockClear();
  route = await import('./route');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('the skill of the query', () => {
  it.each([
    '',
    '?skill=',
    '?skill=Supabase',
    '?skill=a_b',
    '?skill=-a',
    '?skill=a--b',
    `?skill=${'a'.repeat(65)}`,
  ])('refuses %j with 400 and reads nothing', async (query) => {
    const response = await call(query);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_skill' });
    expect(response.headers.get('vary')).toBe('Origin');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('takes a slug of 64 characters', async () => {
    expect((await call(`?skill=${'a'.repeat(64)}`)).status).toBe(200);
  });
});

describe('the run log', () => {
  it('maps the rows of demo_runs_for, read without a session', async () => {
    const response = await call();

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('cache-control')).toBe('public, max-age=30');
    expect(await response.json()).toEqual({
      skill: 'supabase-rls',
      runs: [{ ...ROW, at: '2026-12-24T10:15:30.123Z' }],
    });
    expect(rpc).toHaveBeenCalledWith('demo_runs_for', { p_skill: 'supabase-rls' });
    expect(createAnonymousClient).toHaveBeenCalledWith({
      url: 'http://127.0.0.1:54321',
      publishableKey: 'test-publishable-value',
    });
  });

  it('keeps the order and no more than 50', async () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({ ...ROW, duration_ms: i }));
    rpc.mockResolvedValue({ data: rows, error: null });

    const { runs } = await (await call()).json();

    expect(runs).toHaveLength(50);
    expect(runs.map((run: { duration_ms: number }) => run.duration_ms)).toEqual(
      rows.slice(0, 50).map((row) => row.duration_ms),
    );
  });

  it('gives an empty list for a skill with no runs', async () => {
    rpc.mockResolvedValue({ data: [], error: null });

    expect(await (await call('?skill=nothing-here')).json()).toEqual({
      skill: 'nothing-here',
      runs: [],
    });
  });

  it.each<[string, () => void, string]>([
    [
      'the database refuses',
      () => rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'secret-ish' } }),
      '42501',
    ],
    ['the call throws', () => rpc.mockRejectedValue(new TypeError('secret-ish')), 'TypeError'],
    [
      'a row is not a run',
      () => rpc.mockResolvedValue({ data: [{ ...ROW, result: 'maybe' }], error: null }),
      'bad_rows',
    ],
  ])('gives an empty list and one log line when %s', async (_name, arrange, code) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    arrange();

    const response = await call();

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ skill: 'supabase-rls', runs: [] });
    expect(log.mock.calls).toEqual([[`Run log unavailable: ${code}`]]);
  });

  it('gives an empty list without Supabase settings', async () => {
    vi.stubEnv('SUPABASE_URL', undefined);
    vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', undefined);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(await (await call()).json()).toEqual({ skill: 'supabase-rls', runs: [] });
    expect(createAnonymousClient).not.toHaveBeenCalled();
    expect(log.mock.calls).toEqual([['Run log unavailable: not_configured']]);
  });
});

describe('the cache', () => {
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
  const runs = async (query?: string) => (await (await call(query)).json()).runs;

  it('reads the database once in 30 seconds for a skill, whoever asks', async () => {
    const first = await runs();
    later(29_000);
    address += 1;

    expect(await runs()).toEqual(first);
    expect(rpc).toHaveBeenCalledTimes(1);

    later(1_000);
    await runs();
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('reads once for callers that ask at the same time', async () => {
    await Promise.all([call(), call(), call()]);

    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('reads each skill on its own', async () => {
    await call('?skill=supabase-rls');
    await call('?skill=supabase-realtime');

    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('does not keep a failed read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    rpc.mockResolvedValueOnce({ data: null, error: { code: '57014' } });

    expect(await runs()).toEqual([]);
    const response = await call();

    expect(response.headers.get('cache-control')).toBe('public, max-age=30');
    expect((await response.json()).runs).toHaveLength(1);
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('holds 50 skills, the oldest read again after that', async () => {
    for (let i = 0; i <= 50; i++) await call(`?skill=skill-${i}`);
    rpc.mockClear();

    await call('?skill=skill-50');
    expect(rpc).not.toHaveBeenCalled();
    await call('?skill=skill-0');
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});

describe('CORS', () => {
  const allowed = (response: Response) => response.headers.get('access-control-allow-origin');

  it.each(['GET', 'OPTIONS'])('allows the hub on %s', async (method) => {
    const response = await call('?skill=supabase-rls', { method, headers: { origin: HUB } });

    expect(allowed(response)).toBe(HUB);
    expect(response.headers.get('vary')).toBe('Origin');
    expect(response.headers.has('access-control-allow-credentials')).toBe(false);
  });

  it.each(['GET', 'OPTIONS'])('says nothing to another origin on %s', async (method) => {
    for (const origin of ['https://evil.example', `${HUB}.evil.example`, 'null', undefined]) {
      const response = await call('?skill=supabase-rls', {
        method,
        headers: origin ? { origin } : {},
      });
      const cors = [...response.headers.keys()].filter((key) => key.startsWith('access-control'));

      expect(cors).toEqual([]);
      expect(response.headers.get('vary')).toBe('Origin');
    }
  });

  it('answers a preflight with 204 and the methods', async () => {
    const response = await call('', { method: 'OPTIONS', headers: { origin: HUB } });

    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-methods')).toBe('GET, OPTIONS');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('takes the hub from HUB_ORIGIN', async () => {
    vi.stubEnv('HUB_ORIGIN', 'http://localhost:4000/');

    const local = await call(undefined, { headers: { origin: 'http://localhost:4000' } });
    expect(allowed(local)).toBe('http://localhost:4000');
    expect(allowed(await call(undefined, { headers: { origin: HUB } }))).toBeNull();
  });
});

describe('methods', () => {
  it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'])('answers %s with 405', async (method) => {
    const response = await call(undefined, { method });

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET, OPTIONS');
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('the rate limit', () => {
  it('allows 60 reads a minute per address, then says when to come back', async () => {
    for (let i = 0; i < 60; i++) expect((await call()).status).toBe(200);
    rpc.mockClear();

    const response = await call(undefined, { headers: { origin: HUB } });

    expect(response.status).toBe(429);
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(Number(response.headers.get('retry-after'))).toBeLessThanOrEqual(60);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('access-control-allow-origin')).toBe(HUB);
    expect(rpc).not.toHaveBeenCalled();

    address += 1;
    expect((await call()).status).toBe(200);
  });
});

describe('the response against contracts/runs.schema.json', () => {
  type Schema = {
    type: string;
    properties?: Record<string, Schema>;
    required?: string[];
    items?: Schema;
    maxItems?: number;
    maxLength?: number;
    minimum?: number;
    maximum?: number;
    enum?: unknown[];
    pattern?: string;
  };
  const schema = JSON.parse(readFileSync('contracts/runs.schema.json', 'utf8')) as Schema;

  // The keywords this file uses, and no others.
  function violations(node: Schema, value: unknown, path = '$'): string[] {
    const type = Array.isArray(value)
      ? 'array'
      : Number.isInteger(value)
        ? 'integer'
        : value === null
          ? 'null'
          : typeof value;
    if (type !== node.type) return [`${path}: ${type}, not ${node.type}`];
    if (node.enum && !node.enum.includes(value)) return [`${path}: not in the enum`];
    if (typeof value === 'string') {
      if (node.maxLength !== undefined && value.length > node.maxLength) return [`${path}: long`];
      if (node.pattern && !new RegExp(node.pattern, 'u').test(value)) return [`${path}: pattern`];
    }
    if (typeof value === 'number') {
      if (node.minimum !== undefined && value < node.minimum) return [`${path}: small`];
      if (node.maximum !== undefined && value > node.maximum) return [`${path}: large`];
    }
    if (Array.isArray(value)) {
      if (node.maxItems !== undefined && value.length > node.maxItems) return [`${path}: items`];
      return value.flatMap((item, i) => violations(node.items!, item, `${path}[${i}]`));
    }
    if (type === 'object') {
      const object = value as Record<string, unknown>;
      return [
        ...(node.required ?? [])
          .filter((key) => !(key in object))
          .map((key) => `${path}.${key}: missing`),
        ...Object.entries(object).flatMap(([key, item]) =>
          node.properties?.[key]
            ? violations(node.properties[key], item, `${path}.${key}`)
            : [`${path}.${key}: not in the contract`],
        ),
      ];
    }
    return [];
  }

  it('matches', async () => {
    rpc.mockResolvedValue({
      data: [ROW, { ...ROW, at: '2026-12-24T23:59:59+02:00', result: 'error', duration_ms: 0 }],
      error: null,
    });

    expect(violations(schema, await (await call()).json())).toEqual([]);
  });

  it('would notice a response that does not', () => {
    expect(violations(schema, { runs: [{ ...ROW, at: 'today', result: 'no' }] })).not.toEqual([]);
    expect(violations(schema, {})).toEqual(['$.runs: missing']);
  });
});
