import { describe, expect, it, vi } from 'vitest';
import { run } from './reset-demo.mjs';

const ENV = {
  SUPABASE_URL: 'https://project.supabase.invalid',
  SUPABASE_SECRET_KEY: 'fake-secret-value',
  SUPABASE_PUBLISHABLE_KEY: 'fake-publishable-value',
};
const COUNTS = { companies: 2, users: 10, inquiries: 16, jobs: 16, drafts: 12 };

type Entry = { name: string; id: string | null };
type Refusal = { code?: string; message?: string; statusCode?: string };

/** A bucket held as a set of paths, listed the way Storage lists: one folder level at a time. */
function fakeSupabase(paths: string[] = []) {
  const stored = new Set(paths);
  const steps: string[] = [];
  const bucket = {
    list: vi.fn(async (prefix: string, { limit, offset }: { limit: number; offset: number }) => {
      steps.push(`list ${prefix || '/'} ${offset}`);
      const under = [...stored]
        .filter((path) => !prefix || path.startsWith(`${prefix}/`))
        .map((path) => path.slice(prefix ? prefix.length + 1 : 0).split('/'));
      const entries = new Map<string, Entry>(
        under.map(([name, ...rest]) => [name, { name, id: rest.length ? null : `id-${name}` }]),
      );
      return {
        data: [...entries.values()].slice(offset, offset + limit),
        error: null as Refusal | null,
      };
    }),
    remove: vi.fn(async (names: string[]) => {
      steps.push(`remove ${names.length}`);
      for (const name of names) stored.delete(name);
      return { data: [], error: null as Refusal | null };
    }),
  };
  const rpc = vi.fn(async (name: string) => {
    steps.push(name);
    return { data: COUNTS as unknown, error: null as Refusal | null };
  });
  const client = { storage: { from: vi.fn(() => bucket) }, rpc };
  return { client, bucket, rpc, stored, steps };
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
  const code = await run(env, { createAdmin, seedFiles, print: (line) => lines.push(line) });
  return { code, lines, createAdmin, seedFiles, ...supabase };
}

const printed = (lines: string[]) => {
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0]);
};

describe('the nightly reset', () => {
  it('empties the bucket, restores the database, then uploads the sample files', async () => {
    const { code, lines, steps, stored, createAdmin, seedFiles, client } = await reset();

    expect(code).toBe(0);
    expect(stored.size).toBe(0);
    expect(createAdmin).toHaveBeenCalledWith(ENV.SUPABASE_URL, ENV.SUPABASE_SECRET_KEY);
    expect(client.storage.from).toHaveBeenCalledWith('job-files');
    expect(seedFiles).toHaveBeenCalledWith(ENV.SUPABASE_URL, ENV.SUPABASE_PUBLISHABLE_KEY);
    const restored = steps.indexOf('reset_demo');
    expect(steps.indexOf('remove 3')).toBeLessThan(restored);
    // Looked at once more, before the files go back.
    expect(steps.slice(restored + 1)).toEqual(['list / 0', 'sample files']);
    expect(printed(lines)).toEqual({
      reset: 'ok',
      objects_removed: 3,
      attempts: 1,
      counts: COUNTS,
      sample_files: 4,
      ms: { database: expect.any(Number), files: expect.any(Number), total: expect.any(Number) },
    });
  });

  it('pages through every folder and removes in batches', async () => {
    const paths = Array.from({ length: 250 }, (_, i) => `c1/j1/${String(i).padStart(3, '0')}.png`);
    const { code, stored, steps, lines } = await reset({ supabase: fakeSupabase(paths) });

    expect(code).toBe(0);
    expect(stored.size).toBe(0);
    expect(steps).toContain('list c1/j1 200');
    expect(steps.filter((step) => step.startsWith('remove'))).toEqual([
      'remove 100',
      'remove 100',
      'remove 50',
    ]);
    expect(printed(lines).objects_removed).toBe(250);
  });

  it('removes what arrived meanwhile and tries again when the database refuses', async () => {
    const supabase = fakeSupabase(['c1/j1/a.png']);
    supabase.rpc.mockImplementationOnce(async () => {
      supabase.stored.add('c1/j1/late.png');
      return { data: null, error: { code: 'P0008' } };
    });

    const { code, lines, stored } = await reset({ supabase });

    expect(code).toBe(0);
    expect(stored.size).toBe(0);
    expect(supabase.rpc).toHaveBeenCalledTimes(2);
    expect(printed(lines)).toMatchObject({ attempts: 2, objects_removed: 2 });
  });

  it('removes an object stored while the database was restoring', async () => {
    const supabase = fakeSupabase();
    supabase.rpc.mockImplementationOnce(async () => {
      supabase.stored.add('c1/j1/late.png');
      return { data: COUNTS, error: null };
    });

    const { code, stored } = await reset({ supabase });

    expect(code).toBe(0);
    expect(stored.size).toBe(0);
  });

  it('gives up after five retries', async () => {
    const supabase = fakeSupabase();
    supabase.rpc.mockResolvedValue({ data: null, error: { code: 'P0008' } });

    const { code, lines, seedFiles } = await reset({ supabase });

    expect(code).toBe(1);
    expect(supabase.rpc).toHaveBeenCalledTimes(6);
    expect(seedFiles).not.toHaveBeenCalled();
    expect(printed(lines)).toEqual({ reset: 'failed', step: 'database', code: 'P0008' });
  });

  it.each<[string, (s: ReturnType<typeof fakeSupabase>) => void, object]>([
    [
      'the listing is refused',
      (s) => s.bucket.list.mockResolvedValue({ data: [], error: { statusCode: '403' } }),
      { step: 'storage', code: '403' },
    ],
    [
      'the removal is refused',
      (s) => s.bucket.remove.mockResolvedValue({ data: [], error: { statusCode: '500' } }),
      { step: 'storage', code: '500' },
    ],
    [
      'the database fails',
      (s) =>
        s.rpc.mockResolvedValue({
          data: null,
          error: { code: '42501', message: `for ${ENV.SUPABASE_SECRET_KEY}` },
        }),
      { step: 'database', code: '42501' },
    ],
    [
      'a call throws',
      (s) => s.rpc.mockRejectedValue(new TypeError(`bad ${ENV.SUPABASE_SECRET_KEY}`)),
      { step: 'database', code: 'TypeError' },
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

  it.each(['SUPABASE_URL', 'SUPABASE_SECRET_KEY'])(
    'has nothing to do without %s, and that is no failure',
    async (name) => {
      const { code, lines, createAdmin } = await reset({ env: { ...ENV, [name]: '' } });

      expect(code).toBe(0);
      expect(lines).toEqual(['nothing to reset: Supabase is not configured']);
      expect(createAdmin).not.toHaveBeenCalled();
    },
  );

  // Without it the files could not be put back, so nothing is removed either.
  it('fails before touching anything without the publishable key', async () => {
    const env = { ...ENV, SUPABASE_PUBLISHABLE_KEY: undefined };

    const { code, lines, createAdmin } = await reset({ env });

    expect(code).toBe(1);
    expect(printed(lines)).toEqual({
      reset: 'failed',
      step: 'settings',
      code: 'SUPABASE_PUBLISHABLE_KEY is not set',
    });
    expect(createAdmin).not.toHaveBeenCalled();
  });
});
