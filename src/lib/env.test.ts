import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const URL_NAME = 'SUPABASE_URL';
const KEY_NAME = 'SUPABASE_PUBLISHABLE_KEY';

const log = vi.fn();

// The module remembers what it has reported, so every test gets a fresh one.
const load = () => import('./env');

beforeEach(() => {
  vi.resetModules();
  // What was reported is kept for the whole process, so a test forgets it itself.
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('fixwell.env.reported')];
  log.mockReset();
  vi.spyOn(console, 'error').mockImplementation(log);
  vi.stubEnv(URL_NAME, 'http://127.0.0.1:54321');
  vi.stubEnv(KEY_NAME, 'test-publishable-value');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('supabaseConfig', () => {
  it('returns both values', async () => {
    const { supabaseConfig } = await load();

    expect(supabaseConfig()).toEqual({
      url: 'http://127.0.0.1:54321',
      publishableKey: 'test-publishable-value',
    });
  });

  it('reads the environment at use, not at import', async () => {
    const { supabaseConfig } = await load();
    vi.stubEnv(URL_NAME, 'https://later.example.com');

    expect(supabaseConfig()?.url).toBe('https://later.example.com');
  });

  it.each([undefined, ''])('is null, silently, when both are %j', async (value) => {
    vi.stubEnv(URL_NAME, value);
    vi.stubEnv(KEY_NAME, value);
    const { supabaseConfig } = await load();

    expect(supabaseConfig()).toBeNull();
    expect(log).not.toHaveBeenCalled();
  });

  it.each([
    [URL_NAME, undefined, 'test-publishable-value'],
    [URL_NAME, '', 'test-publishable-value'],
    [KEY_NAME, undefined, 'http://127.0.0.1:54321'],
    [KEY_NAME, '', 'http://127.0.0.1:54321'],
  ])('is null when only %s is %j, naming it once', async (name, value, other) => {
    vi.stubEnv(name, value);
    const { supabaseConfig } = await load();

    expect(supabaseConfig()).toBeNull();
    expect(supabaseConfig()).toBeNull();
    expect(log).toHaveBeenCalledTimes(1);
    const message = log.mock.calls.flat().join(' ');
    expect(message).toContain(name);
    expect(message).not.toContain(other);
  });

  // The proxy and the pages are bundled apart, each with a copy of this module.
  it('reports once per process, not once per copy of the module', async () => {
    vi.stubEnv(KEY_NAME, undefined);
    (await load()).supabaseConfig();
    vi.resetModules();
    (await load()).supabaseConfig();

    expect(log).toHaveBeenCalledTimes(1);
  });

  it.each(['not a url', 'ftp://files.example.com', 'javascript:alert(1)'])(
    'is null for the URL %s and reports the name once, without the value',
    async (value) => {
      vi.stubEnv(URL_NAME, value);
      const { supabaseConfig } = await load();

      expect(supabaseConfig()).toBeNull();
      expect(supabaseConfig()).toBeNull();
      expect(log).toHaveBeenCalledTimes(1);
      const message = log.mock.calls.flat().join(' ');
      expect(message).toContain(URL_NAME);
      expect(message).not.toContain(value);
    },
  );
});

describe('requireSupabaseConfig', () => {
  it('returns the values, or throws when there are none', async () => {
    const { requireSupabaseConfig, NotConfiguredError } = await load();

    expect(requireSupabaseConfig().publishableKey).toBe('test-publishable-value');
    vi.stubEnv(KEY_NAME, undefined);
    expect(() => requireSupabaseConfig()).toThrow(NotConfiguredError);
  });
});
