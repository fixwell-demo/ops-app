import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readConfig } from './config.ts';

const ENV: Record<string, string> = {
  INBOUND_HMAC_SECRET: 'test-secret-not-real',
  INBOUND_COMPANY_SLUG: 'fixwell',
  SUPABASE_URL: 'http://kong:8000',
  SUPABASE_SECRET_KEYS: '{"default":"test-key-not-real"}',
};
const read = (env: Record<string, string | undefined>) => readConfig((name) => env[name]);

describe('readConfig', () => {
  it('reads the settings of the function', () => {
    expect(read(ENV)).toEqual({
      ok: true,
      secret: 'test-secret-not-real',
      companySlug: 'fixwell',
      supabaseUrl: 'http://kong:8000',
      serviceKey: 'test-key-not-real',
      clientIpHeader: undefined,
    });
  });

  it.each(['INBOUND_HMAC_SECRET', 'INBOUND_COMPANY_SLUG', 'SUPABASE_URL'])(
    'names %s when it is missing or empty',
    (name) => {
      expect(read({ ...ENV, [name]: undefined })).toEqual({ ok: false, missing: name });
      expect(read({ ...ENV, [name]: '' })).toEqual({ ok: false, missing: name });
    },
  );

  it.each([undefined, '', 'not json', '{}', 'null', '{"default":""}'])(
    'falls back to the legacy key when SUPABASE_SECRET_KEYS is %j',
    (keys) => {
      const env = { ...ENV, SUPABASE_SECRET_KEYS: keys };

      expect(read({ ...env, SUPABASE_SERVICE_ROLE_KEY: 'legacy-not-real' })).toMatchObject({
        serviceKey: 'legacy-not-real',
      });
      expect(read(env)).toEqual({ ok: false, missing: 'SUPABASE_SECRET_KEYS' });
    },
  );

  it('takes the header of the caller address when set', () => {
    expect(read({ ...ENV, CLIENT_IP_HEADER: 'cf-connecting-ip' })).toMatchObject({
      clientIpHeader: 'cf-connecting-ip',
    });
  });
});

// Deno and Node must run the same code.
describe('deno.json', () => {
  const json = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
  const { imports } = json('./deno.json');
  const lock = json('../../../package-lock.json');

  it.each(['zod', '@supabase/supabase-js'])('pins %s to the installed version', (name) => {
    expect(imports[name]).toBe(`npm:${name}@${lock.packages[`node_modules/${name}`].version}`);
  });
});
