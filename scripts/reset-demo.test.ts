import { describe, expect, it, vi } from 'vitest';
import { run } from './reset-demo.mjs';

const ENV = {
  SUPABASE_URL: 'https://project.supabase.invalid',
  SUPABASE_SECRET_KEY: 'fake-secret-value',
  SUPABASE_PUBLISHABLE_KEY: 'fake-publishable-value',
};
const COUNTS = { companies: 2, users: 10, inquiries: 16, jobs: 16, drafts: 12 };

type Refusal = { code?: string; message?: string; statusCode?: string; name?: string };
type Reply = { data: unknown; error: Refusal | null; status?: number };

/** What supabase-js answers when the request never got there. */
const NETWORK: Reply = {
  data: null,
  error: { code: '', message: `TypeError: fetch failed ${ENV.SUPABASE_SECRET_KEY}` },
  status: 0,
};

/** A bucket and the job_files rows as sets of paths; orphans are what has no row. */
function fakeSupabase(objects: string[] = [], rows: string[] = []) {
  const stored = new Set(objects);
  const withRow = new Set(rows);
  const steps: string[] = [];
  const reset = vi.fn(async (): Promise<Reply> => ({ data: COUNTS, error: null, status: 200 }));
  const orphans = vi.fn(async (): Promise<Reply> => {
    const names = [...stored].filter((path) => !withRow.has(path)).sort();
    return { data: names.slice(0, 1000), error: null, status: 200 };
  });
  const rpc = vi.fn((name: string) => {
    steps.push(name);
    if (name === 'reset_demo') return reset();
    if (name === 'job_file_orphans') return orphans();
    throw new Error(`unexpected rpc ${name}`);
  });
  const remove = vi.fn(async (names: string[]) => {
    steps.push(`remove ${names.length}`);
    for (const name of names) stored.delete(name);
    return { data: [], error: null as Refusal | null };
  });
  const client = { storage: { from: vi.fn(() => ({ remove })) }, rpc };
  return { client, remove, rpc, reset, orphans, stored, steps };
}

async function reset({
  env = ENV as Record<string, string | undefined>,
  supabase = fakeSupabase(['c1/j1/a.png', 'c1/j2/b.pdf', 'c2/j3/c.png']),
  seedFiles = vi.fn(async () => {
    supabase.steps.push('sample files');
    return { added: 4, failed: [] as string[] };
  }),
} = {}) {
  const lines: string[] = [];
  const createAdmin = vi.fn(() => supabase.client);
  const sleep = vi.fn(async (ms: number) => {
    supabase.steps.push(`sleep ${ms}`);
  });
  const code = await run(env, {
    createAdmin,
    seedFiles,
    sleep,
    print: (line) => {
      supabase.steps.push('print');
      lines.push(line);
    },
  });
  return {
    code,
    lines,
    createAdmin,
    seedFiles,
    sleep,
    supabase,
    ...supabase,
    reset: supabase.reset,
  };
}

const printed = (lines: string[]) => {
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0]);
};

describe('the nightly reset', () => {
  it('restores the database, removes the files without a row, uploads the samples, reports', async () => {
    const { code, lines, steps, stored, createAdmin, seedFiles, client } = await reset();

    expect(code).toBe(0);
    expect(stored.size).toBe(0);
    expect(createAdmin).toHaveBeenCalledWith(ENV.SUPABASE_URL, ENV.SUPABASE_SECRET_KEY);
    expect(client.storage.from).toHaveBeenCalledWith('job-files');
    expect(seedFiles).toHaveBeenCalledWith(ENV.SUPABASE_URL, ENV.SUPABASE_PUBLISHABLE_KEY);
    expect(steps).toEqual([
      'reset_demo',
      'job_file_orphans',
      'remove 3',
      'job_file_orphans',
      'sample files',
      'print',
    ]);
    expect(printed(lines)).toEqual({
      reset: 'ok',
      objects_removed: 3,
      attempts: 1,
      counts: COUNTS,
      sample_files: 4,
      ms: { database: expect.any(Number), files: expect.any(Number), total: expect.any(Number) },
    });
  });

  it('never removes an object that has a row', async () => {
    const supabase = fakeSupabase(['c1/j1/kept.png', 'c1/j1/orphan.png'], ['c1/j1/kept.png']);

    const { code, stored, remove } = await reset({ supabase });

    expect(code).toBe(0);
    expect([...stored]).toEqual(['c1/j1/kept.png']);
    expect(remove.mock.calls).toEqual([[['c1/j1/orphan.png']]]);
  });

  it('asks again until no orphan is left, removing in batches', async () => {
    const paths = Array.from({ length: 1250 }, (_, i) => `c1/j1/${String(i).padStart(4, '0')}`);
    const { code, stored, orphans, remove, lines } = await reset({ supabase: fakeSupabase(paths) });

    expect(code).toBe(0);
    expect(stored.size).toBe(0);
    expect(orphans).toHaveBeenCalledTimes(3);
    expect(remove.mock.calls.every(([names]) => names.length <= 100)).toBe(true);
    expect(printed(lines).objects_removed).toBe(1250);
  });

  it('gives up after 20 rounds that leave orphans, without uploading', async () => {
    const supabase = fakeSupabase();
    supabase.orphans.mockResolvedValue({ data: ['c1/j1/stuck.png'], error: null });

    const { code, lines, remove, seedFiles } = await reset({ supabase });

    expect(code).toBe(1);
    expect(remove).toHaveBeenCalledTimes(20);
    expect(seedFiles).not.toHaveBeenCalled();
    expect(printed(lines)).toEqual({ reset: 'failed', step: 'storage', code: 'orphans_remain' });
  });

  it.each<[string, Reply]>([
    ['a deadlock', { data: null, error: { code: '40P01' }, status: 500 }],
    ['a lock that took too long', { data: null, error: { code: '55P03' }, status: 500 }],
    ['the time limit', { data: null, error: { code: '57014' }, status: 500 }],
    ['a network error', NETWORK],
  ])('tries the database again after %s, with a pause', async (_name, refusal) => {
    const supabase = fakeSupabase();
    supabase.reset.mockResolvedValueOnce(refusal);

    const { code, lines, steps, sleep } = await reset({ supabase });

    expect(code).toBe(0);
    expect(steps.slice(0, 3)).toEqual(['reset_demo', 'sleep 2000', 'reset_demo']);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(printed(lines)).toMatchObject({ attempts: 2 });
  });

  it.each<[string, Reply, string]>([
    ['40P01', { data: null, error: { code: '40P01' }, status: 500 }, '40P01'],
    ['a network error', NETWORK, 'network'],
  ])('gives up after three retries of %s', async (_name, refusal, word) => {
    const supabase = fakeSupabase();
    supabase.reset.mockResolvedValue(refusal);

    const { code, lines, orphans, seedFiles } = await reset({ supabase });

    expect(code).toBe(1);
    expect(supabase.reset).toHaveBeenCalledTimes(4);
    expect(orphans).not.toHaveBeenCalled();
    expect(seedFiles).not.toHaveBeenCalled();
    expect(printed(lines)).toEqual({ reset: 'failed', step: 'database', code: word });
  });

  it.each<[string, (s: ReturnType<typeof fakeSupabase>) => void, object]>([
    [
      'the database refuses',
      (s) =>
        s.reset.mockResolvedValue({
          data: null,
          error: { code: '42501', message: `for ${ENV.SUPABASE_SECRET_KEY}` },
          status: 403,
        }),
      { step: 'database', code: '42501' },
    ],
    [
      'the answer has no code but a status',
      (s) => s.reset.mockResolvedValue({ data: null, error: { message: 'bad' }, status: 502 }),
      { step: 'database', code: '502' },
    ],
    [
      'a call throws',
      (s) => s.reset.mockRejectedValue(new TypeError(`bad ${ENV.SUPABASE_SECRET_KEY}`)),
      { step: 'database', code: 'TypeError' },
    ],
    [
      'the orphans cannot be listed',
      (s) => s.orphans.mockResolvedValue(NETWORK),
      { step: 'storage', code: 'network' },
    ],
    [
      'the orphans are not names',
      (s) => s.orphans.mockResolvedValue({ data: [{ name: 'x' }], error: null }),
      { step: 'storage', code: 'bad_names' },
    ],
    [
      'the removal is refused',
      (s) => s.remove.mockResolvedValue({ data: [], error: { statusCode: '500' } }),
      { step: 'storage', code: '500' },
    ],
    [
      'the removal does not get there',
      (s) =>
        s.remove.mockResolvedValue({
          data: [],
          error: { name: 'StorageUnknownError', message: 'fetch failed' },
        }),
      { step: 'storage', code: 'network' },
    ],
  ])('fails when %s, naming the step and the code alone', async (_name, arrange, failure) => {
    const supabase = fakeSupabase(['c1/j1/a.png']);
    arrange(supabase);

    const { code, lines } = await reset({ supabase });

    expect(code).toBe(1);
    expect(printed(lines)).toEqual({ reset: 'failed', ...failure });
    for (const value of Object.values(ENV)) expect(lines.join()).not.toContain(value);
  });

  it('fails when a sample file does', async () => {
    const seedFiles = vi.fn(async () => ({
      added: 3,
      failed: ['failed fixwell before-the-repair.png: upload 500'],
    }));

    const { code, lines } = await reset({ seedFiles });

    expect(code).toBe(1);
    expect(printed(lines)).toEqual({
      reset: 'failed',
      step: 'files',
      code: 'failed fixwell before-the-repair.png: upload 500',
    });
  });

  it('prints no key and no address', async () => {
    const { lines } = await reset();

    for (const value of Object.values(ENV)) expect(lines.join()).not.toContain(value);
  });

  it.each([undefined, ''])('has nothing to do when SUPABASE_URL is %j', async (value) => {
    const env = { ...ENV, SUPABASE_URL: value };

    const { code, lines, createAdmin } = await reset({ env });

    expect(code).toBe(0);
    expect(lines).toEqual(['nothing to reset: Supabase is not configured']);
    expect(createAdmin).not.toHaveBeenCalled();
  });

  // A database that is there and is not reset must not pass for a good night.
  it.each(['SUPABASE_SECRET_KEY', 'SUPABASE_PUBLISHABLE_KEY'])(
    'fails before touching anything without %s',
    async (name) => {
      const { code, lines, createAdmin } = await reset({ env: { ...ENV, [name]: '' } });

      expect(code).toBe(1);
      expect(printed(lines)).toEqual({
        reset: 'failed',
        step: 'settings',
        code: `${name} is not set`,
      });
      for (const value of Object.values(ENV)) expect(lines.join()).not.toContain(value);
      expect(createAdmin).not.toHaveBeenCalled();
    },
  );
});
