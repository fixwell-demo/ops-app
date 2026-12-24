import { headers } from 'next/headers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ createAnonymousClient: vi.fn() }));
vi.mock('next/headers', () => ({ headers: vi.fn(), cookies: vi.fn() }));
vi.mock('@/lib/supabase/anonymous', () => ({
  createAnonymousClient: mocks.createAnonymousClient,
}));

const COUNTS = {
  own: { inquiries: 8, jobs: 8, drafts: 6 },
  other: { inquiries: 0, jobs: 0, drafts: 0 },
};
type Answer = { data: unknown; error: { code?: string; message?: string } | null };

const signIn = vi.fn();
const rpc = vi.fn<(email: string, name: string, args?: unknown) => Promise<Answer>>();
const signOut = vi.fn();

function fakeClient() {
  let email = '';
  return {
    auth: {
      signInWithPassword: (credentials: { email: string; password: string }) => {
        email = credentials.email;
        return signIn(credentials);
      },
      signOut: (options: unknown) => signOut(email, options),
    },
    rpc: (name: string, args?: unknown) => rpc(email, name, args),
  };
}

const FIXWELL = 'fixwell.manager@example.com';
const HARBOURLINE = 'harbourline.manager@example.com';

let address = 0;
const fromNewAddress = () => {
  address += 1;
  vi.mocked(headers).mockResolvedValue(
    new Headers({ 'x-forwarded-for': `198.51.100.${address}` }) as Awaited<
      ReturnType<typeof headers>
    >,
  );
};

// The cache and the limits live as long as the module: every test loads its own.
let run: typeof import('./actions').runIsolationCheck;

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-12-24T10:00:00Z') });
  vi.resetModules();
  vi.clearAllMocks();
  mocks.createAnonymousClient.mockImplementation(fakeClient);
  signIn.mockResolvedValue({ error: null });
  signOut.mockResolvedValue({ error: null });
  rpc.mockResolvedValue({ data: COUNTS, error: null });
  fromNewAddress();
  run = (await import('./actions')).runIsolationCheck;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

describe('runIsolationCheck', () => {
  it('asks as each of the two demo managers and passes the numbers through', async () => {
    const state = await run();

    expect(signIn.mock.calls.map(([c]) => c)).toEqual([
      { email: FIXWELL, password: 'northbay-demo-login' },
      { email: HARBOURLINE, password: 'northbay-demo-login' },
    ]);
    expect(rpc.mock.calls).toEqual([
      [FIXWELL, 'run_isolation_check', undefined],
      [HARBOURLINE, 'run_isolation_check', undefined],
    ]);
    // This session only: the default would sign out every visitor using the same login.
    expect(signOut.mock.calls).toEqual([
      [FIXWELL, { scope: 'local' }],
      [HARBOURLINE, { scope: 'local' }],
    ]);
    expect(state).toEqual({
      ok: true,
      checks: [
        {
          company: 'Fixwell Home Services',
          otherCompany: 'Harbourline Property Care',
          result: { counts: COUNTS, checkedAt: '2026-12-24T10:00:00.000Z' },
        },
        {
          company: 'Harbourline Property Care',
          otherCompany: 'Fixwell Home Services',
          result: { counts: COUNTS, checkedAt: '2026-12-24T10:00:00.000Z' },
        },
      ],
    });
  });

  it('passes on rows of the other company that could be read', async () => {
    const leak = { ...COUNTS, other: { inquiries: 2, jobs: 0, drafts: 0 } };
    rpc.mockResolvedValue({ data: leak, error: null });

    const state = await run();

    expect(state.ok && state.checks[0].result?.counts).toEqual(leak);
  });

  it('serves everyone the same result for a minute', async () => {
    const first = await run();
    later(59_000);
    fromNewAddress();

    expect(await run()).toEqual(first);
    expect(signIn).toHaveBeenCalledTimes(2);

    later(1_000);
    await run();
    expect(signIn).toHaveBeenCalledTimes(4);
  });

  it('runs once for visitors who ask at the same time', async () => {
    const states = await Promise.all([run(), run(), run()]);

    expect(signIn).toHaveBeenCalledTimes(2);
    expect(states[1]).toEqual(states[0]);
    expect(states[2]).toEqual(states[0]);
  });

  it('shows the held numbers when a company was checked within the minute', async () => {
    await run();
    later(60_000);
    rpc.mockImplementation(async (email) =>
      email === FIXWELL ? { data: null, error: { code: 'P0005' } } : { data: COUNTS, error: null },
    );

    const state = await run();

    expect(state.ok && state.checks.map((check) => check.result?.checkedAt)).toEqual([
      '2026-12-24T10:00:00.000Z',
      '2026-12-24T10:01:00.000Z',
    ]);
    expect(signOut).toHaveBeenCalledTimes(4);
  });

  it('has no numbers to show for such a company when none are held', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'P0005' } });

    const state = await run();

    expect(state.ok && state.checks.map((check) => check.result)).toEqual([null, null]);
  });

  it.each<[string, () => void, string]>([
    [
      'the sign-in is refused',
      () => signIn.mockResolvedValue({ error: { code: 'invalid_credentials', message: 'x@y' } }),
      'sign-in invalid_credentials',
    ],
    [
      'the check is refused',
      () => rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'x@y' } }),
      'check 42501',
    ],
    [
      'the numbers are not numbers',
      () => rpc.mockResolvedValue({ data: { own: {} }, error: null }),
      'bad_counts',
    ],
    ['a call throws', () => signIn.mockRejectedValue(new TypeError('x@y')), 'TypeError'],
  ])('says it could not run when %s, and does not try again at once', async (_n, arrange, code) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    arrange();

    const state = await run();

    expect(state).toEqual({
      ok: false,
      error: 'The check could not be run just now. Try again in a minute.',
    });
    expect(log.mock.calls).toEqual([[`Isolation check failed: ${code}`]]);
    signIn.mockClear();
    expect(await run()).toEqual(state);
    expect(signIn).not.toHaveBeenCalled();
  });

  it('takes its sign-ins from the budget of the login page, under one key of its own', async () => {
    const { signInAttempts } = await import('@/lib/auth/sign-in-attempts');
    const check = vi.spyOn(signInAttempts, 'check');

    await run();

    expect(check.mock.calls).toEqual([['isolation-check'], ['isolation-check']]);
  });

  it('signs nobody in once that budget is spent', async () => {
    const { signInAttempts } = await import('@/lib/auth/sign-in-attempts');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(signInAttempts, 'check').mockReturnValue({ allowed: false, retryAfterSeconds: 60 });

    expect((await run()).ok).toBe(false);
    expect(mocks.createAnonymousClient).not.toHaveBeenCalled();
  });

  it('limits one address to 5 runs a minute, cached ones included', async () => {
    for (let i = 0; i < 5; i++) expect((await run()).ok).toBe(true);

    expect(await run()).toEqual({
      ok: false,
      error: 'Too many runs from your address. Try again in a minute.',
    });
    fromNewAddress();
    expect((await run()).ok).toBe(true);
  });

  it('does nothing without Supabase settings', async () => {
    vi.stubEnv('SUPABASE_URL', undefined);
    vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', undefined);

    expect(await run()).toEqual({
      ok: false,
      error: "The demo's database is not connected yet.",
    });
    expect(mocks.createAnonymousClient).not.toHaveBeenCalled();
  });
});
