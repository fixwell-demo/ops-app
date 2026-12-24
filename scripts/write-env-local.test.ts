import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { inboundValues, mergeEnvFile, publicValues } from './write-env-local.mjs';

const STATUS = [
  'ANON_KEY="legacy"',
  'API_URL="http://127.0.0.1:54321"',
  'PUBLISHABLE_KEY="publishable-value"',
  'SECRET_KEY="secret-value"',
  'Stopped services: [a b]',
].join('\n');

describe('publicValues', () => {
  it('maps the CLI names to the public names and takes nothing else', () => {
    expect(publicValues(STATUS)).toEqual({
      NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'publishable-value',
    });
  });

  // What the CLI prints when only the database is running.
  it('refuses output without the API values', () => {
    expect(() => publicValues('DB_URL="postgresql://x"')).toThrow('npm run stack:start');
  });
});

describe('mergeEnvFile', () => {
  it('writes the variables into an empty file', () => {
    expect(mergeEnvFile('', { A: '1', B: '2' })).toBe('A=1\nB=2\n');
  });

  it('replaces them and keeps unrelated lines', () => {
    expect(mergeEnvFile('# mine\nOTHER=x\nA=old\n', { A: 'new' })).toBe('# mine\nOTHER=x\nA=new\n');
  });
});

describe('mergeEnvFile with lines that already say the same', () => {
  const current = '# mine\n\nINBOUND_HMAC_SECRET="ab#cd"\nexport B=\'2\'\n';

  it('leaves them byte for byte', () => {
    expect(mergeEnvFile(current, { INBOUND_HMAC_SECRET: 'ab#cd', B: '2' })).toBe(current);
  });

  it('only appends what is missing', () => {
    expect(mergeEnvFile(current, { INBOUND_HMAC_SECRET: 'ab#cd', C: '3' })).toBe(`${current}C=3\n`);
  });

  it('writes a value so that it is read back whole', () => {
    for (const value of ['ab#cd', ' padded ', 'say "x" #1', "it's #1"]) {
      expect(parseEnv(mergeEnvFile('', { A: value })).A).toBe(value);
    }
  });
});

describe('inboundValues', () => {
  const generate = () => 'generated-not-real';

  it('generates a secret, names the demo company and the caller-address header', () => {
    expect(inboundValues('', '', generate)).toEqual({
      INBOUND_HMAC_SECRET: 'generated-not-real',
      INBOUND_COMPANY_SLUG: 'fixwell',
      CLIENT_IP_HEADER: 'cf-connecting-ip',
    });
  });

  it('keeps what the function file holds', () => {
    const current =
      'INBOUND_HMAC_SECRET=kept-not-real\nINBOUND_COMPANY_SLUG=harbourline\nCLIENT_IP_HEADER=x-real-ip\n';

    expect(inboundValues(current, 'INBOUND_HMAC_SECRET=other\n', generate)).toEqual({
      INBOUND_HMAC_SECRET: 'kept-not-real',
      INBOUND_COMPANY_SLUG: 'harbourline',
      CLIENT_IP_HEADER: 'x-real-ip',
    });
  });

  it('takes the secret of the sender when the function has none', () => {
    const local = 'INBOUND_HMAC_SECRET=senders-not-real\n';

    expect(inboundValues('', local, generate).INBOUND_HMAC_SECRET).toBe('senders-not-real');
  });

  it('replaces an empty secret', () => {
    const empty = 'INBOUND_HMAC_SECRET=\n';

    expect(inboundValues(empty, empty, generate).INBOUND_HMAC_SECRET).toBe('generated-not-real');
  });

  it('generates 32 random bytes as hex', () => {
    const first = inboundValues('', '').INBOUND_HMAC_SECRET;

    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(inboundValues('', '').INBOUND_HMAC_SECRET).not.toBe(first);
  });
});
