import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  createReport,
  DEMO_ACCOUNTS,
  exitCode,
  Failed,
  formatLine,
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
