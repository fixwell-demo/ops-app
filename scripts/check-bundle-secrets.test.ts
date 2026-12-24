import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findLeaks, RUNTIME_ENV, SERVER_ONLY_ENV } from './check-bundle-secrets.mjs';

const SECRET = 'planted-sentinel-value';
const script = fileURLToPath(new URL('./check-bundle-secrets.mjs', import.meta.url));

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'bundle-check-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function plant(path: string, content: string): Promise<string> {
  const file = join(root, path);
  await mkdir(join(file, '..'), { recursive: true });
  await writeFile(file, content);
  return file;
}

describe('findLeaks', () => {
  it('reports a value planted in a nested file with its name and file', async () => {
    await plant('chunks/clean.js', 'const a = 1;');
    const file = await plant('chunks/app/page.js', `const k="${SECRET}";`);

    await expect(findLeaks(root, { STRIPE_SECRET_KEY: SECRET })).resolves.toEqual([
      { name: 'STRIPE_SECRET_KEY', file },
    ]);
  });

  it('returns an empty list for a clean directory', async () => {
    await plant('chunks/clean.js', 'const a = 1;');

    await expect(findLeaks(root, { STRIPE_SECRET_KEY: SECRET })).resolves.toEqual([]);
  });

  it('ignores values shorter than 8 characters', async () => {
    await plant('chunks/short.js', 'const k="1234567";');

    await expect(findLeaks(root, { STRIPE_SECRET_KEY: '1234567' })).resolves.toEqual([]);
  });

  it('never puts the value in the result', async () => {
    await plant('chunks/page.js', SECRET);

    const leaks = await findLeaks(root, { STRIPE_SECRET_KEY: SECRET });

    expect(leaks).toHaveLength(1);
    expect(JSON.stringify(leaks)).not.toContain(SECRET);
  });
});

describe('command line', () => {
  // Only the variables under test, so the machine's own environment cannot change the result.
  function run(env: Record<string, string>) {
    const result = spawnSync(process.execPath, [script], {
      cwd: root,
      env: { NODE_ENV: 'test', PATH: process.env.PATH, ...env },
      encoding: 'utf8',
    });
    return { status: result.status, output: result.stdout + result.stderr };
  }

  it('covers the four server-only variables', () => {
    expect(SERVER_ONLY_ENV).toEqual([
      'SUPABASE_SECRET_KEY',
      'STRIPE_SECRET_KEY',
      'STRIPE_WEBHOOK_SECRET',
      'INBOUND_HMAC_SECRET',
    ]);
  });

  it('exits 0 and names what it checked when the bundle is clean', async () => {
    await plant('.next/static/chunks/clean.js', 'const a = 1;');

    const { status, output } = run({ STRIPE_SECRET_KEY: SECRET });

    expect(status).toBe(0);
    expect(output).toContain('1 file');
    expect(output).toContain('STRIPE_SECRET_KEY');
    expect(output).not.toContain(SECRET);
  });

  it('exits 1 on a leak, naming the variable and file but not the value', async () => {
    await plant('.next/static/chunks/page.js', SECRET);

    const { status, output } = run({ INBOUND_HMAC_SECRET: SECRET });

    expect(status).toBe(1);
    expect(output).toContain('INBOUND_HMAC_SECRET');
    expect(output).toContain(join('.next', 'static', 'chunks', 'page.js'));
    expect(output).not.toContain(SECRET);
  });

  it('exits 1 when .next/static does not exist', () => {
    const { status, output } = run({ STRIPE_SECRET_KEY: SECRET });

    expect(status).toBe(1);
    expect(output).toContain('does not exist');
  });

  it('exits 1 when none of the variables is set', async () => {
    await plant('.next/static/chunks/clean.js', 'const a = 1;');

    const { status, output } = run({});

    expect(status).toBe(1);
    expect(output).toContain('nothing to check');
  });

  it('exits 1 when the only variable set is too short to search for', async () => {
    await plant('.next/static/chunks/clean.js', 'const a = 1;');

    expect(run({ STRIPE_SECRET_KEY: 'short' }).status).toBe(1);
  });

  describe('values that are read at run time', () => {
    const URL_VALUE = 'https://bundle-check-sentinel.supabase.invalid';
    const env = { STRIPE_SECRET_KEY: SECRET, SUPABASE_URL: URL_VALUE };

    it('are the two Supabase settings, and verify:bundle builds with a value for each', async () => {
      const manifest = await readFile(new URL('../package.json', import.meta.url), 'utf8');
      const { scripts } = JSON.parse(manifest) as { scripts: Record<string, string> };

      expect(RUNTIME_ENV).toEqual(['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY']);
      for (const name of RUNTIME_ENV) {
        expect(scripts['verify:bundle']).toMatch(new RegExp(` ${name}=\\S*bundle-check-sentinel`));
      }
    });

    it.each(['server/app/page.js', 'standalone/server.js', 'static/chunks/a.js'])(
      'must not be built into .next/%s',
      async (path) => {
        await plant('.next/static/chunks/clean.js', 'const a = 1;');
        await plant(`.next/${path}`, `const u="${URL_VALUE}";`);

        const { status, output } = run(env);

        expect(status).toBe(1);
        expect(output).toContain('SUPABASE_URL');
        expect(output).toContain(join('.next', ...path.split('/')));
        expect(output).not.toContain(URL_VALUE);
      },
    );

    it('pass when the build output does not hold them', async () => {
      await plant('.next/static/chunks/clean.js', 'const a = 1;');
      await plant('.next/server/app/page.js', 'const u = process.env.SUPABASE_URL;');

      const { status, output } = run(env);

      expect(status).toBe(0);
      expect(output).toContain('SUPABASE_URL');
    });

    // The standalone server gets a copy of package.json, where verify:bundle names the values.
    it('ignore the copy of package.json, and only that one', async () => {
      await plant('.next/static/chunks/clean.js', 'const a = 1;');
      await plant('.next/standalone/package.json', `"SUPABASE_URL=${URL_VALUE}"`);

      expect(run(env).status).toBe(0);

      await plant('.next/server/package.json', URL_VALUE);

      expect(run(env).status).toBe(1);
    });

    // The server output may name server-only values: only the client bundle is searched for them.
    it('do not widen the search for server-only values', async () => {
      await plant('.next/static/chunks/clean.js', 'const a = 1;');
      await plant('.next/server/app/page.js', SECRET);

      expect(run(env).status).toBe(0);
    });
  });
});
