import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publicEnv } from './env';

const URL_NAME = 'NEXT_PUBLIC_SUPABASE_URL';
const KEY_NAME = 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY';

const messageOf = (read: () => unknown): string => {
  try {
    read();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('expected a throw');
};

beforeEach(() => {
  vi.stubEnv(URL_NAME, 'http://127.0.0.1:54321');
  vi.stubEnv(KEY_NAME, 'test-publishable-value');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('publicEnv', () => {
  it('returns the configured values', () => {
    expect(publicEnv.NEXT_PUBLIC_SUPABASE_URL).toBe('http://127.0.0.1:54321');
    expect(publicEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY).toBe('test-publishable-value');
  });

  it('reads the environment at use, not at import', () => {
    vi.stubEnv(URL_NAME, 'https://later.example.com');

    expect(publicEnv.NEXT_PUBLIC_SUPABASE_URL).toBe('https://later.example.com');
  });

  it.each([URL_NAME, KEY_NAME] as const)('names %s when it is missing', (name) => {
    vi.stubEnv(name, undefined);

    expect(messageOf(() => publicEnv[name])).toContain(name);
  });

  it('rejects an empty publishable key', () => {
    vi.stubEnv(KEY_NAME, '');

    expect(messageOf(() => publicEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)).toContain(KEY_NAME);
  });

  it.each(['not a url', 'ftp://files.example.com', 'javascript:alert(1)'])(
    'rejects the URL %s without repeating it',
    (value) => {
      vi.stubEnv(URL_NAME, value);

      const message = messageOf(() => publicEnv.NEXT_PUBLIC_SUPABASE_URL);

      expect(message).toContain(URL_NAME);
      expect(message).not.toContain(value);
    },
  );
});
