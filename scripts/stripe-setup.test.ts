import { describe, expect, it, vi } from 'vitest';
import { stripeConfig } from '../src/lib/stripe/config';
import { accountParams, run, stripeSettings } from './stripe-setup.mjs';

const key = (kind: 'sk' | 'rk', mode: 'test' | 'live') => [kind, mode, 'notarealkey'].join('_');

const ENV = {
  SUPABASE_URL: 'https://project.supabase.invalid',
  SUPABASE_SECRET_KEY: 'supabase-secret-not-real',
  STRIPE_SECRET_KEY: key('sk', 'test'),
};
const SUBCONTRACTORS = [
  { id: 'sub-1', name: 'Tideway Plumbing', email: 'tideway.plumbing@example.com' },
  { id: 'sub-2', name: 'Lantern Appliance Care', email: null },
];

function fakes({ failFor = '', stored = true } = {}) {
  const made: unknown[] = [];
  const stripe = {
    accounts: {
      create: vi.fn(async (params: unknown, options: { idempotencyKey: string }) => {
        if (failFor && options.idempotencyKey.includes(failFor)) {
          throw Object.assign(new Error(`bad ${ENV.STRIPE_SECRET_KEY}`), {
            type: 'StripeInvalidRequestError',
            code: 'parameter_invalid',
          });
        }
        made.push(params);
        return { id: `acct_Test${made.length}` };
      }),
      update: vi.fn(async () => ({})),
    },
    tokens: { create: vi.fn(async () => ({ id: 'btok_Test' })) },
    balanceSettings: { update: vi.fn(async () => ({})) },
  };
  const rpc = vi.fn(async () => ({ data: stored, error: null }));
  const supabase = {
    from: () => ({
      select: () => ({
        is: () => ({ order: async () => ({ data: SUBCONTRACTORS, error: null }) }),
      }),
    }),
    rpc,
  };
  const lines: string[] = [];
  const deps = {
    createStripe: vi.fn(() => stripe),
    createAdmin: vi.fn(() => supabase),
    print: (line: string) => lines.push(line),
  };
  return { stripe, rpc, lines, deps };
}

describe('run', () => {
  it('makes an account per subcontractor without one, with manual payouts, and stores it', async () => {
    const { stripe, rpc, lines, deps } = fakes();

    expect(await run(ENV, deps)).toBe(0);
    expect(stripe.accounts.create).toHaveBeenNthCalledWith(1, expect.anything(), {
      idempotencyKey: 'subcontractor:sub-1:account',
    });
    expect(stripe.accounts.update).toHaveBeenNthCalledWith(1, 'acct_Test1', {
      external_account: 'btok_Test',
      tos_acceptance: { date: expect.any(Number), ip: '127.0.0.1' },
    });
    expect(stripe.balanceSettings.update).toHaveBeenNthCalledWith(
      1,
      { payments: { payouts: { schedule: { interval: 'manual' } } } },
      { stripeAccount: 'acct_Test1' },
    );
    expect(rpc).toHaveBeenNthCalledWith(1, 'set_subcontractor_account', {
      p_subcontractor_id: 'sub-1',
      p_stripe_account_id: 'acct_Test1',
    });
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(lines.join('\n')).toContain('acct_Test2');
    expect(lines.join('\n')).not.toContain(ENV.STRIPE_SECRET_KEY);
    expect(lines.join('\n')).not.toContain(ENV.SUPABASE_SECRET_KEY);
  });

  it('turns payouts to manual before the account is stored, so none is stored without it', async () => {
    const { stripe, rpc, deps } = fakes();
    stripe.balanceSettings.update.mockRejectedValue({ type: 'StripeAPIError' });

    expect(await run(ENV, deps)).toBe(1);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('goes on after a failure, says its type and code only, and ends with 1', async () => {
    const { rpc, lines, deps } = fakes({ failFor: 'sub-1' });

    expect(await run(ENV, deps)).toBe(1);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(lines[0]).toContain('sub-1');
    expect(lines[0]).toContain('StripeInvalidRequestError parameter_invalid');
    expect(lines.join('\n')).not.toContain(ENV.STRIPE_SECRET_KEY);
  });

  it('counts an id the database did not take as a failure', async () => {
    const { deps } = fakes({ stored: false });

    expect(await run(ENV, deps)).toBe(1);
  });

  it.each([
    { STRIPE_SECRET_KEY: '' },
    { STRIPE_SECRET_KEY: key('sk', 'live') },
    { STRIPE_SECRET_KEY: key('rk', 'live'), STRIPE_API_HOST: '127.0.0.1' },
    { STRIPE_SECRET_KEY: key('rk', 'test') },
    { SUPABASE_URL: '' },
    { SUPABASE_SECRET_KEY: '' },
  ])('refuses to start, calling nothing: %o', async (values) => {
    const { deps, lines } = fakes();

    expect(await run({ ...ENV, ...values }, deps)).toBe(1);
    expect(deps.createStripe).not.toHaveBeenCalled();
    expect(deps.createAdmin).not.toHaveBeenCalled();
    expect(lines.join('\n')).not.toContain('notarealkey');
  });

  // Made-up account ids would be stored where every reset keeps them.
  it.each(['127.0.0.1', 'localhost', 'host.docker.internal'])(
    'refuses a mock Stripe (%s) with a database that is not local',
    async (host) => {
      const { deps, lines } = fakes();

      expect(await run({ ...ENV, STRIPE_API_HOST: host }, deps)).toBe(1);
      expect(deps.createStripe).not.toHaveBeenCalled();
      expect(deps.createAdmin).not.toHaveBeenCalled();
      expect(lines).toEqual([
        'refused: a mock Stripe host (STRIPE_API_HOST) only goes with a local database (SUPABASE_URL)',
      ]);
    },
  );

  it('takes a mock with a local database', async () => {
    const { deps } = fakes();
    const env = { ...ENV, SUPABASE_URL: 'http://127.0.0.1:54321', STRIPE_API_HOST: '127.0.0.1' };

    expect(await run(env, deps)).toBe(0);
  });

  it('refuses a Stripe host that is neither Stripe nor on this machine', async () => {
    const { deps, lines } = fakes();

    expect(await run({ ...ENV, STRIPE_API_HOST: 'evil.example' }, deps)).toBe(1);
    expect(deps.createStripe).not.toHaveBeenCalled();
    expect(lines).toEqual([
      'refused: STRIPE_API_HOST has to be a loopback address or host.docker.internal',
    ]);
  });

  it('asks a local stack for its secret key when none is given', async () => {
    const { deps } = fakes();
    const localSecretKey = vi.fn(() => 'local-secret-not-real');
    const env = { ...ENV, SUPABASE_URL: 'http://127.0.0.1:54321', SUPABASE_SECRET_KEY: '' };

    expect(await run(env, { ...deps, localSecretKey })).toBe(0);
    expect(deps.createAdmin).toHaveBeenCalledWith(env.SUPABASE_URL, 'local-secret-not-real');
  });

  it('never asks the local stack for the key of another database', async () => {
    const { deps } = fakes();
    const localSecretKey = vi.fn(() => 'local-secret-not-real');

    expect(await run({ ...ENV, SUPABASE_SECRET_KEY: '' }, { ...deps, localSecretKey })).toBe(1);
    expect(localSecretKey).not.toHaveBeenCalled();
  });
});

describe('accountParams', () => {
  it('is the same on every run, as the idempotency key of the creation requires', () => {
    expect(accountParams(SUBCONTRACTORS[0])).toEqual(accountParams(SUBCONTRACTORS[0]));
    expect(accountParams(SUBCONTRACTORS[0])).not.toHaveProperty('tos_acceptance');
  });

  it('asks for an account that the platform answers for and no one has to onboard', () => {
    expect(accountParams(SUBCONTRACTORS[0])).toMatchObject({
      controller: {
        stripe_dashboard: { type: 'none' },
        fees: { payer: 'application' },
        losses: { payments: 'application' },
        requirement_collection: 'application',
      },
      capabilities: { transfers: { requested: true }, card_payments: { requested: true } },
      metadata: { subcontractor_id: 'sub-1' },
    });
  });
});

// The script cannot import the app's TypeScript when it runs, so the two guards are kept in step.
describe('the key guard of the script and of the app', () => {
  it.each([
    [key('sk', 'test'), ''],
    [key('rk', 'test'), ''],
    [key('sk', 'live'), ''],
    [key('sk', 'live'), '127.0.0.1'],
    ['anything', '127.0.0.1'],
    ['anything', 'api.stripe.com'],
    ['anything', ''],
    [key('sk', 'test'), 'api.stripe.com'],
    [key('sk', 'test'), 'evil.example'],
    ['anything', 'host.docker.internal'],
    ['anything', 'localhost'],
    ['anything', '::1'],
    ['', '127.0.0.1'],
  ])('agree on %#', (secretKey, host) => {
    vi.stubEnv('STRIPE_SECRET_KEY', secretKey);
    vi.stubEnv('STRIPE_API_HOST', host);
    vi.stubEnv('APP_URL', 'http://localhost:3100');
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const script = stripeSettings({ STRIPE_SECRET_KEY: secretKey, STRIPE_API_HOST: host });

    expect(script === null).toBe(stripeConfig() === null);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
});
