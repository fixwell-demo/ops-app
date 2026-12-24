import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createReport,
  DEMO_ACCOUNTS,
  exitCode,
  ensureStatus,
  Failed,
  formatLine,
  joinRefusalOf,
  judgeChange,
  readEnv,
  refusalOf,
  redact,
  run,
  schemaErrors,
  Skipped,
} from './verify-deployment.mjs';

// Made up, in the shapes of the real ones.
const KEY = 'sb_publishable_not-a-real-key';
const SECRET = 'not-a-real-hmac-secret';
// Built at run time so that no token-shaped literal sits in the repository.
const TOKEN = ['eyJ' + 'hbGciOiJub25lIn0', 'made-up-payload', 'made-up-signature'].join('.');

function collect(secrets: string[] = []) {
  const lines: string[] = [];
  return { lines, report: createReport((line: string) => lines.push(line), secrets) };
}

describe('formatLine', () => {
  it('lines up the status before the name and the detail', () => {
    expect(formatLine('ok', 'auth', 'signed in')).toBe('ok    auth  signed in');
    expect(formatLine('FAIL', 'auth', '401')).toBe('FAIL  auth  401');
    expect(formatLine('skip', 'app')).toBe('skip  app');
  });
});

describe('exitCode', () => {
  it('is 1 as soon as one check failed', () => {
    expect(exitCode(['ok', 'FAIL', 'ok'])).toBe(1);
  });

  it('is 0 when nothing failed, a skip included', () => {
    expect(exitCode(['ok', 'skip'])).toBe(0);
  });
});

describe('createReport', () => {
  it('reports what a check returns or throws', async () => {
    const { lines, report } = collect();

    await report.check('one', async () => 'fine');
    await report.check('two', async () => {
      throw new Failed('3 rows');
    });
    await report.check('three', async () => {
      throw new Skipped('not set');
    });

    expect(lines).toEqual(['ok    one  fine', 'FAIL  two  3 rows', 'skip  three  not set']);
    expect(report.statuses).toEqual(['ok', 'FAIL', 'skip']);
  });

  it('prints the kind of an unexpected error, never its message', async () => {
    const { lines, report } = collect();

    await report.check('net', async () => {
      const cause = Object.assign(new Error(`to ${SECRET}`), { code: 'ECONNREFUSED' });
      throw new TypeError(`fetch failed for ?token=${TOKEN}`, { cause });
    });

    expect(lines).toEqual(['FAIL  net  TypeError ECONNREFUSED']);
  });

  it('takes secrets out of a detail', async () => {
    const { lines, report } = collect([SECRET]);

    await report.check('leak', async () => `${SECRET} ${KEY} ${TOKEN} /sign/x?token=abc.def`);

    expect(lines).toEqual(['ok    leak  [hidden] [hidden] [hidden] /sign/x?token=[hidden]']);
  });
});

describe('redact', () => {
  it.each(['sb_secret_abc-123', 'sbp_0123abc'])('hides %s', (value) => {
    expect(redact(`key ${value}`, [])).toBe('key [hidden]');
  });

  it('ignores a secret that is not set', () => {
    expect(redact('as it was', [undefined, ''])).toBe('as it was');
  });
});

describe('run', () => {
  it('fails at once, naming the settings that are missing', async () => {
    const lines: string[] = [];

    const code = await run({ SUPABASE_PUBLISHABLE_KEY: KEY }, (line: string) => lines.push(line));

    expect(code).toBe(1);
    expect(lines).toEqual(['FAIL  settings  not set: SUPABASE_URL']);
  });
});

it('checks the eight demo logins and no admin', () => {
  expect(DEMO_ACCOUNTS).toHaveLength(8);
  expect(DEMO_ACCOUNTS.filter((account: string) => account.includes('admin'))).toEqual([]);
});

describe('schemaErrors with the runs contract', () => {
  const schema = JSON.parse(
    readFileSync(new URL('../contracts/runs.schema.json', import.meta.url), 'utf8'),
  );
  const entry = {
    at: '2026-12-24T10:00:00.000Z',
    input: 'in',
    output: 'out',
    duration_ms: 3,
    result: 'ok',
  };

  it('accepts a valid answer', () => {
    expect(schemaErrors(schema, { skill: 'supabase-rls', runs: [entry] })).toEqual([]);
  });

  it.each([
    [{}, '$.runs missing'],
    [{ runs: {} }, '$.runs type'],
    [{ runs: [{ ...entry, at: 'yesterday' }] }, '$.runs[0].at pattern'],
    [{ runs: [{ ...entry, result: 'maybe' }] }, '$.runs[0].result enum'],
    [{ runs: [{ ...entry, duration_ms: -1 }] }, '$.runs[0].duration_ms minimum'],
    [{ runs: [{ ...entry, input: 'x'.repeat(501) }] }, '$.runs[0].input maxLength'],
    [{ runs: Array(51).fill(entry) }, '$.runs maxItems'],
    [{ skill: 'Not A Slug', runs: [] }, '$.skill pattern'],
  ])('refuses %#', (value, error) => {
    expect(schemaErrors(schema, value)).toContain(error);
  });
});

describe('refusalOf', () => {
  type Kind = Parameters<typeof refusalOf>[0];
  type Answer = Parameters<typeof refusalOf>[1];
  const answer = (status: number | undefined, code: string, onResult = false) =>
    onResult ? { status, error: { code } } : { error: { status, code } };

  it.each<[Kind, Answer, string]>([
    ['dataApi', answer(401, '42501', true), '401 42501'],
    ['dataApi', answer(403, '42501', true), '403 42501'],
    ['unexposedSchema', answer(406, 'PGRST106', true), '406 PGRST106'],
    ['wrongPassword', answer(400, 'invalid_credentials'), '400 invalid_credentials'],
    ['signUp', answer(422, 'signup_disabled'), '422 signup_disabled'],
    [
      'anonymousSignIn',
      answer(422, 'anonymous_provider_disabled'),
      '422 anonymous_provider_disabled',
    ],
    ['anonymousSignIn', answer(422, 'signup_disabled'), '422 signup_disabled'],
    ['storageRead', answer(400, 'NoSuchKey'), '400 NoSuchKey'],
    ['storageWrite', answer(400, 'AccessDenied'), '400 AccessDenied'],
    ['storageCopy', answer(400, 'NoSuchKey'), '400 NoSuchKey'],
    ['storageCopy', answer(400, 'AccessDenied'), '400 AccessDenied'],
    ['publicUrl', answer(400, 'NoSuchBucket'), '400 NoSuchBucket'],
  ])('%s takes %o', (kind, given, detail) => {
    expect(refusalOf(kind, given)).toBe(detail);
  });

  it.each<[Kind, Answer, string]>([
    ['dataApi', { status: 200, error: null }, 'it went through'],
    // A renamed table or function.
    ['dataApi', answer(404, 'PGRST205', true), 'not the refusal expected: 404 PGRST205'],
    ['dataApi', answer(500, '42501', true), 'not the refusal expected: 500 42501'],
    // A network error, as each library reports it.
    ['dataApi', answer(0, '', true), 'not the refusal expected: no answer'],
    ['signUp', answer(0, ''), 'not the refusal expected: no answer'],
    ['storageRead', answer(undefined, ''), 'not the refusal expected: no answer'],
    [
      'wrongPassword',
      answer(429, 'over_request_rate_limit'),
      'not the refusal expected: 429 over_request_rate_limit',
    ],
    ['signUp', answer(422, 'weak_password'), 'not the refusal expected: 422 weak_password'],
    // A renamed route of Storage.
    ['storageRead', answer(404, 'NoSuchKey'), 'not the refusal expected: 404 NoSuchKey'],
    ['storageWrite', answer(400, 'NoSuchKey'), 'not the refusal expected: 400 NoSuchKey'],
    ['publicUrl', answer(404, ''), 'not the refusal expected: 404'],
  ])('%s fails on %o', (kind, given, detail) => {
    expect(() => refusalOf(kind, given)).toThrow(new Failed(detail));
  });
});

describe('joinRefusalOf', () => {
  type Kind = Parameters<typeof joinRefusalOf>[0];
  const join = (status: string, message?: string) => ({
    status,
    error: message === undefined ? undefined : new Error(message),
  });

  it.each<[Kind, string]>([
    ['private', 'Unauthorized: You do not have permissions to read from this Channel'],
    ['public', 'PrivateOnly: This project only allows private channels'],
  ])('takes the refusal of a %s channel', (kind, message) => {
    expect(joinRefusalOf(kind, join('CHANNEL_ERROR', message))).toBe('refused');
  });

  it.each<[Kind, ReturnType<typeof join>, string]>([
    ['private', join('SUBSCRIBED'), 'it joined'],
    ['private', join('TIMED_OUT'), 'not refused: TIMED_OUT'],
    // A socket that could not be opened.
    ['private', join('CHANNEL_ERROR'), 'not refused: CHANNEL_ERROR'],
    ['private', join('CHANNEL_ERROR', 'websocket error'), 'not refused: CHANNEL_ERROR'],
    ['public', join('CHANNEL_ERROR', 'Unauthorized: no'), 'not refused: CHANNEL_ERROR'],
  ])('fails on %s %o', (kind, given, detail) => {
    expect(() => joinRefusalOf(kind, given)).toThrow(new Failed(detail));
  });
});

describe('ensureStatus', () => {
  it('passes on the status expected', () => {
    expect(() => ensureStatus('broadcast', 202, 202)).not.toThrow();
  });

  it.each([
    [200, 'broadcast: 200, not 202'],
    [404, 'broadcast: 404, not 202'],
    [500, 'broadcast: 500, not 202'],
    [0, 'broadcast: no answer, not 202'],
  ])('fails on %i', (status, detail) => {
    expect(() => ensureStatus('broadcast', status, 202)).toThrow(new Failed(detail));
  });
});

describe('judgeChange', () => {
  const unchanged = async () => {};
  const changed = async () => {
    throw new Failed('email changed');
  };

  it('passes an accepted change that left the account as it was', async () => {
    await expect(judgeChange('email', 200, unchanged)).resolves.toBe(
      'accepted, unchanged afterwards',
    );
  });

  it('fails an accepted change that changed the account', async () => {
    await expect(judgeChange('email', 200, changed)).rejects.toThrow(new Failed('email changed'));
  });

  it.each([400, 500])('skips an email change answered %i, having looked', async (status) => {
    const looked = vi.fn(unchanged);

    await expect(judgeChange('email', status, looked)).rejects.toThrow(
      new Skipped(`auth service answered ${status}; the freeze trigger was not exercised`),
    );
    expect(looked).toHaveBeenCalledOnce();
  });

  it('fails a refused email change that changed the account all the same', async () => {
    await expect(judgeChange('email', 500, changed)).rejects.toThrow(new Failed('email changed'));
  });

  it.each(['password', 'metadata'] as const)('requires 200 of the change of %s', async (what) => {
    await expect(judgeChange(what, 500, unchanged)).rejects.toThrow(
      new Failed(`the change of ${what}: 500, not 200`),
    );
  });
});

describe('readEnv', () => {
  it.each([
    [[], {}, undefined],
    [['--account-changes'], {}, '1'],
    [[], { VERIFY_ACCOUNT_CHANGES: '1' }, '1'],
  ])('reads %o with %o', (argv, env, expected) => {
    expect(readEnv(argv, env).VERIFY_ACCOUNT_CHANGES).toBe(expected);
  });

  it('refuses a flag it does not know', () => {
    expect(() => readEnv(['--account-change'], {})).toThrow();
  });
});

describe('a deployment where every endpoint answers 404', () => {
  const server = createServer((_request, response) => {
    response.writeHead(404, { 'Content-Type': 'application/json' });
    response.end('{}');
  });
  let url = '';
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (typeof address === 'object' && address) url = `http://127.0.0.1:${address.port}`;
  });
  afterAll(() => {
    server.close();
  });

  it('passes no check, and leaves the account changes out unless asked', async () => {
    const lines: string[] = [];

    const code = await run(
      { SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: KEY, APP_URL: url },
      (line: string) => lines.push(line),
    );

    expect(code).toBe(1);
    expect(lines.filter((line) => line.startsWith('ok '))).toEqual([]);
    const changes = lines.filter((line) => line.includes('cannot be changed'));
    expect(changes).toHaveLength(3);
    for (const line of changes) {
      expect(line).toMatch(/^skip .*signs out other sessions of a shared demo login/);
    }
  }, 30_000);
});
