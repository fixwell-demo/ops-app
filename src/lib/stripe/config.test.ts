import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Put together at run time: nothing shaped like a key is written in this repository.
const key = (kind: 'sk' | 'rk', mode: 'test' | 'live') => [kind, mode, 'notarealkey'].join('_');

const NAMES = [
  'STRIPE_SECRET_KEY',
  'STRIPE_CURRENCY',
  'STRIPE_API_HOST',
  'STRIPE_API_PORT',
  'STRIPE_API_PROTOCOL',
  'APP_URL',
];
let logged: ReturnType<typeof vi.spyOn>;

async function config() {
  const { stripeConfig } = await import('./config');
  return stripeConfig();
}

const set = (values: Record<string, string>) => {
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
};

beforeEach(() => {
  vi.resetModules();
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('fixwell.env.reported')];
  for (const name of NAMES) vi.stubEnv(name, '');
  vi.stubEnv('APP_URL', 'http://localhost:3100');
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('stripeConfig', () => {
  it('is null without a key, and says nothing: payments are simply not connected', async () => {
    expect(await config()).toBeNull();
    expect(logged).not.toHaveBeenCalled();
  });

  it('takes a test key, in euros unless told otherwise', async () => {
    set({ STRIPE_SECRET_KEY: key('sk', 'test') });

    expect(await config()).toEqual({
      secretKey: key('sk', 'test'),
      currency: 'eur',
      appUrl: 'http://localhost:3100',
    });
  });

  it('takes another currency of three lower-case letters only', async () => {
    set({ STRIPE_SECRET_KEY: key('sk', 'test'), STRIPE_CURRENCY: 'gbp' });
    expect((await config())?.currency).toBe('gbp');

    for (const currency of ['EUR', 'eu', 'euro', '€']) {
      set({ STRIPE_CURRENCY: currency });
      expect(await config()).toBeNull();
    }
  });

  it.each([key('rk', 'test'), 'something-else'])(
    'refuses a key that is not a test key, naming the variable and not the value (%#)',
    async (value) => {
      set({ STRIPE_SECRET_KEY: value });

      expect(await config()).toBeNull();
      expect(await config()).toBeNull();
      expect(logged).toHaveBeenCalledTimes(1);
      expect(String(logged.mock.calls[0])).toContain('STRIPE_SECRET_KEY');
      expect(String(logged.mock.calls[0])).not.toContain(value);
    },
  );

  it('takes any key for a mock host', async () => {
    set({
      STRIPE_SECRET_KEY: 'anything',
      STRIPE_API_HOST: '127.0.0.1',
      STRIPE_API_PORT: '12111',
      STRIPE_API_PROTOCOL: 'http',
    });

    expect((await config())?.apiHost).toEqual({
      host: '127.0.0.1',
      port: 12111,
      protocol: 'http',
    });
  });

  it.each([
    ['sk', ''],
    ['rk', ''],
    ['sk', '127.0.0.1'],
    ['rk', '127.0.0.1'],
  ] as const)('always refuses a live key (%s, mock host "%s")', async (kind, host) => {
    set({ STRIPE_SECRET_KEY: key(kind, 'live'), STRIPE_API_HOST: host });

    expect(await config()).toBeNull();
  });

  it('does not take the address of Stripe itself for a mock', async () => {
    set({ STRIPE_SECRET_KEY: 'anything', STRIPE_API_HOST: 'api.stripe.com' });

    expect(await config()).toBeNull();
  });

  it.each<Record<string, string>>([
    { STRIPE_API_PORT: 'twelve' },
    { STRIPE_API_PORT: '70000' },
    { STRIPE_API_PROTOCOL: 'ftp' },
  ])('is null for a mock address that cannot be used: %o', async (values) => {
    set({ STRIPE_SECRET_KEY: key('sk', 'test'), STRIPE_API_HOST: '127.0.0.1', ...values });

    expect(await config()).toBeNull();
  });

  it.each(['', 'not-a-url', 'ftp://app.example.com'])(
    'needs the address of the app for the way back from the payment page ("%s")',
    async (appUrl) => {
      set({ STRIPE_SECRET_KEY: key('sk', 'test'), APP_URL: appUrl });

      expect(await config()).toBeNull();
      expect(String(logged.mock.calls[0])).toContain('APP_URL');
    },
  );
});
