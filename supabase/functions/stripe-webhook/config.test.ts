import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readConfig } from './config.ts';

const ENV: Record<string, string> = {
  STRIPE_WEBHOOK_SECRET: 'platform-test-value',
  SUPABASE_URL: 'http://kong:8000',
  SUPABASE_SECRET_KEYS: '{"default":"test-key-not-real"}',
};
const read = (env: Record<string, string | undefined>) => readConfig((name) => env[name]);

describe('readConfig', () => {
  it('needs no receiver and no Connect secret', () => {
    expect(read(ENV)).toEqual({
      ok: true,
      secrets: ['platform-test-value'],
      supabaseUrl: 'http://kong:8000',
      serviceKey: 'test-key-not-real',
      clientIpHeader: undefined,
      receiverUrl: undefined,
      receiverSecret: undefined,
    });
  });

  it('reads the optional settings', () => {
    const env = {
      ...ENV,
      STRIPE_CONNECT_WEBHOOK_SECRET: 'connect-test-value',
      AUTOMATION_WEBHOOK_URL: 'https://automation.example.com/h',
      OUTBOUND_HMAC_SECRET: 'outbound-test-value',
      CLIENT_IP_HEADER: 'cf-connecting-ip',
    };

    expect(read(env)).toMatchObject({
      secrets: ['platform-test-value', 'connect-test-value'],
      receiverUrl: 'https://automation.example.com/h',
      receiverSecret: 'outbound-test-value',
      clientIpHeader: 'cf-connecting-ip',
    });
  });

  it.each([
    ['STRIPE_WEBHOOK_SECRET', 'STRIPE_WEBHOOK_SECRET'],
    ['SUPABASE_URL', 'SUPABASE_URL'],
    ['SUPABASE_SECRET_KEYS', 'SUPABASE_SECRET_KEYS'],
  ])('names %s when it is missing or empty', (name, missing) => {
    expect(read({ ...ENV, [name]: undefined })).toEqual({ ok: false, missing });
    expect(read({ ...ENV, [name]: '' })).toEqual({ ok: false, missing });
  });
});

// Deno and Node must run the same code.
describe('deno.json', () => {
  const json = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
  const { imports } = json('./deno.json');
  const lock = json('../../../package-lock.json');

  it.each(['stripe', 'zod', '@supabase/supabase-js'])(
    'pins %s to the installed version',
    (name) => {
      expect(imports[name]).toBe(`npm:${name}@${lock.packages[`node_modules/${name}`].version}`);
    },
  );
});
