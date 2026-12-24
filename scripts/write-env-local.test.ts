import { describe, expect, it } from 'vitest';
import { mergeEnvFile, publicValues } from './write-env-local.mjs';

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
