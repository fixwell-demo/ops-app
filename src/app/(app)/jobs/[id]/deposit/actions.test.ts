import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '@/lib/auth/session';
import { formatDateTime } from '@/lib/format';
import { createStripe } from '@/lib/stripe/client';
import { closableAt } from '@/lib/stripe/deposits';
import { createClient } from '@/lib/supabase/server';
import { COMPANY_ID, fakeSupabase, formData } from '@/test/fake-supabase';
import { cancelDeposit, releasePayout, requestDeposit } from './actions';

vi.mock('next/headers', () => ({ headers: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
vi.mock('@/lib/stripe/client', () => ({ createStripe: vi.fn() }));

const JOB = '11111111-2222-4000-8000-000000000001';
const SUB = '11111111-6666-4000-8000-000000000001';
const PAGE = 'https://checkout.stripe.com/c/pay/cs_test_Abc';
const TOO_MANY = { ok: false, error: 'Too many requests. Try again in a minute.' };
const NOT_ALLOWED = { ok: false, error: 'Not allowed.' };
const NOT_FOUND = { ok: false, error: 'Not found.' };
const FAILED = { ok: false, error: 'Something went wrong. Please try again.' };
const NO_PAYMENTS = { ok: false, error: 'Payments are not connected in this demo yet.' };
const NO_ANSWER = { ok: false, error: 'The payment provider did not answer. Try again.' };
const NOT_RELEASED = { ok: false, error: 'This payout could not be released. Reload the page.' };
const TOO_LATE = { ok: false, error: 'This deposit can no longer be cancelled. Reload the page.' };
const NOT_AVAILABLE = {
  ok: false,
  error: "The funds are not available on the subcontractor's balance yet.",
};
const NOT_DONE = { ok: false, error: 'The payout can be released when the job is done.' };

const stripe = {
  checkout: { sessions: { create: vi.fn(), retrieve: vi.fn(), expire: vi.fn() } },
  payouts: { create: vi.fn(), list: vi.fn() },
  balance: { retrieve: vi.fn() },
  paymentIntents: { retrieve: vi.fn() },
};
/** What the SDK's list gives: every item of every page, one after another. */
const pages = (...all: { metadata: Record<string, string> | null }[][]) => ({
  async *[Symbol.asyncIterator]() {
    for (const page of all) yield* page;
  },
});
const stripeError = (type: string, code?: string) =>
  Object.assign(new Error('a message that quotes acct_Secret'), { type, code });

let supabase: ReturnType<typeof fakeSupabase>;
let logged: ReturnType<typeof vi.spyOn>;
// Sessions are remembered by deposit id for a while: every test has a deposit of its own.
let made = 0;
let DEPOSIT: string;

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const HOUR = 3_600_000;

function signedInAs(role: Role | null, deposit: Record<string, unknown> = {}) {
  supabase = fakeSupabase(role);
  vi.mocked(createClient).mockResolvedValue(supabase.client);
  supabase.respondRpc('request_deposit', { data: DEPOSIT });
  supabase.respondRpc('expire_deposit', { data: false });
  supabase.respondRpc('release_deposit', { data: 2 });
  supabase.respond('deposits.select', {
    data: {
      id: DEPOSIT,
      job_id: JOB,
      subcontractor_id: SUB,
      amount_minor: 15050,
      fee_minor: 1505,
      currency: 'eur',
      status: 'pending',
      stripe_account_id: 'acct_Test1',
      returned_at: null,
      refunded_at: null,
      released_at: '2027-01-01T12:00:00+00:00',
      stripe_payment_intent_id: 'pi_Test1',
      // A minute old: the clock moves on with every test.
      created_at: ago(60_000),
      ...deposit,
    },
  });
}

const request = (amount = '150,50', jobId = JOB, subcontractorId = SUB) =>
  requestDeposit(null, formData({ jobId, subcontractorId, amount }));
const cancel = () => cancelDeposit(null, formData({ id: DEPOSIT }));
const release = () => releasePayout(null, formData({ id: DEPOSIT }));

const from = (address: string) =>
  vi
    .mocked(headers)
    .mockResolvedValue(
      new Headers({ 'x-forwarded-for': address }) as Awaited<ReturnType<typeof headers>>,
    );

const rpcNames = () => supabase.calls.map((call) => call.name);
const stripeCalls = () =>
  [
    stripe.checkout.sessions.create,
    stripe.checkout.sessions.retrieve,
    stripe.checkout.sessions.expire,
    stripe.payouts.create,
    stripe.payouts.list,
    stripe.balance.retrieve,
    stripe.paymentIntents.retrieve,
  ].flatMap((call) => call.mock.calls);

// The limits live as long as the module: every test starts well past the window of the last.
let clock = Date.parse('2027-01-01T00:00:00Z');

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime((clock += 3_600_000));
  DEPOSIT = `11111111-7777-4000-8000-${String((made += 1)).padStart(12, '0')}`;
  vi.stubEnv('STRIPE_SECRET_KEY', ['sk', 'test', 'notarealkey'].join('_'));
  vi.stubEnv('APP_URL', 'http://localhost:3100');
  vi.mocked(createStripe).mockReturnValue(stripe as unknown as ReturnType<typeof createStripe>);
  const session = { id: 'cs_test_Abc', status: 'open', url: PAGE };
  stripe.checkout.sessions.create.mockReset().mockResolvedValue(session);
  stripe.checkout.sessions.retrieve.mockReset().mockResolvedValue(session);
  stripe.checkout.sessions.expire.mockReset().mockResolvedValue({ status: 'expired' });
  stripe.payouts.create.mockReset().mockResolvedValue({ id: 'po_Test1' });
  stripe.payouts.list.mockReset().mockReturnValue(pages([]));
  stripe.balance.retrieve
    .mockReset()
    .mockResolvedValue({ available: [{ currency: 'eur', amount: 100_000 }] });
  stripe.paymentIntents.retrieve.mockReset().mockResolvedValue({
    latest_charge: { refunded: false },
  });
  from('203.0.113.7');
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  signedInAs('manager');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const actions = [
  { name: 'requestDeposit', run: () => request() },
  { name: 'cancelDeposit', run: () => cancel() },
  { name: 'releasePayout', run: () => release() },
];

describe.each(actions)('$name', ({ run }) => {
  it.each([null, 'dispatcher', 'technician'] as const)(
    'refuses %s without asking Stripe or the database for anything',
    async (role) => {
      signedInAs(role);

      expect(await run()).toEqual(NOT_ALLOWED);
      expect(stripeCalls()).toEqual([]);
      expect(supabase.calls).toEqual([]);
      expect(supabase.log).toEqual([]);
    },
  );

  it.each(['admin', 'manager'] as const)('is open to a %s', async (role) => {
    signedInAs(role);

    expect(await run()).toMatchObject({ ok: true });
  });
});

describe('requestDeposit', () => {
  it('asks the database first, then Stripe with what was stored', async () => {
    expect(await request()).toEqual({ ok: true, url: PAGE });

    // No currency and no id of Stripe's: the database fixes the terms.
    expect(supabase.calls).toEqual([
      {
        name: 'request_deposit',
        args: { p_job_id: JOB, p_subcontractor_id: SUB, p_amount_minor: 15050 },
      },
    ]);
    expect(supabase.queries[0].filters).toEqual({ id: DEPOSIT, company_id: COMPANY_ID });
    expect(stripe.checkout.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        client_reference_id: DEPOSIT,
        metadata: { deposit_id: DEPOSIT },
        payment_intent_data: {
          transfer_data: { destination: 'acct_Test1' },
          application_fee_amount: 1505,
          metadata: { deposit_id: DEPOSIT },
        },
        success_url: 'http://localhost:3100/pay/thanks',
      }),
      { idempotencyKey: `deposit:${DEPOSIT}:checkout` },
    );
    expect(supabase.writes()).toEqual([]);
    expect(revalidatePath).toHaveBeenCalledWith(`/jobs/${JOB}`);
  });

  it.each(['4.99', '500.01', '-5', '1.234', 'ten', '', '1,000.00'])(
    'refuses the amount "%s" at the field, asking nobody',
    async (amount) => {
      const result = await request(amount);

      expect(result).toMatchObject({ ok: false, error: 'Check the highlighted fields.' });
      expect(result).toHaveProperty('fieldErrors.amount');
      expect(supabase.calls).toEqual([]);
      expect(stripeCalls()).toEqual([]);
    },
  );

  it('refuses ids that are no ids', async () => {
    expect(await request('10', 'job', 'sub')).toHaveProperty('fieldErrors.subcontractorId');
    expect(supabase.calls).toEqual([]);
  });

  it('says that payments are not connected', async () => {
    vi.stubEnv('STRIPE_SECRET_KEY', '');

    expect(await request()).toEqual(NO_PAYMENTS);
    expect(supabase.calls).toEqual([]);
    expect(stripeCalls()).toEqual([]);
  });

  it('takes five calls a minute from a user, and from an address', async () => {
    for (let call = 0; call < 5; call += 1) expect(await request()).toMatchObject({ ok: true });

    from('198.51.100.1');
    expect(await request()).toEqual(TOO_MANY);
    from('203.0.113.7');
    supabase.userId = 'user-2';
    expect(await request()).toEqual(TOO_MANY);
  });

  it('answers as for a job that is not there when the database says null', async () => {
    supabase.respondRpc('request_deposit', { data: null });

    expect(await request()).toEqual(NOT_FOUND);
    expect(stripeCalls()).toEqual([]);
  });

  it.each([
    ['23514', 'job is cancelled', 'A deposit cannot be requested for a cancelled job.'],
    [
      '23514',
      'subcontractor has no connected account',
      'This subcontractor has no payout account yet.',
    ],
    [
      '23505',
      'duplicate key value violates unique constraint "deposits_one_active_per_job_idx"',
      'This job already has a deposit in progress.',
    ],
    ['23505', 'job already has an active deposit', 'This job already has a deposit in progress.'],
    [
      'P0003',
      'daily deposit limit reached',
      "This company has reached today's limit of deposit requests.",
    ],
    ['XX000', 'something', 'Something went wrong. Please try again.'],
  ])('maps %s "%s"', async (code, message, error) => {
    supabase.respondRpc('request_deposit', { error: { code, message } });

    expect(await request()).toEqual({ ok: false, error });
    expect(stripeCalls()).toEqual([]);
  });

  it('puts an amount the database refuses at the field', async () => {
    supabase.respondRpc('request_deposit', {
      error: { code: '23514', message: 'violates check constraint "deposits_amount_minor_check"' },
    });

    expect(await request()).toHaveProperty('fieldErrors.amount');
  });

  // The session may exist all the same, so the deposit is left open for the same call again.
  it('leaves the request open when Stripe fails, and logs no message', async () => {
    stripe.checkout.sessions.create.mockRejectedValue(stripeError('StripeConnectionError'));

    expect(await request()).toEqual({
      ok: false,
      error:
        'The payment provider did not answer. The request is saved: reload the page to try again.',
    });
    expect(rpcNames()).toEqual(['request_deposit']);
    expect(String(logged.mock.calls)).toContain('StripeConnectionError');
    expect(String(logged.mock.calls)).not.toContain('acct_Secret');
    expect(revalidatePath).toHaveBeenCalled();
  });

  it('asks Stripe nothing when the deposit cannot be read back', async () => {
    supabase.respond('deposits.select', { error: { code: 'XX000', message: 'no' } });

    expect(await request()).toEqual(FAILED);
    expect(stripeCalls()).toEqual([]);
    expect(revalidatePath).toHaveBeenCalled();
  });
});

describe('cancelDeposit', () => {
  it('finds the session with the same call and ends it, leaving the deposit to the event', async () => {
    expect(await cancel()).toEqual({ ok: true });

    expect(stripe.checkout.sessions.create).toHaveBeenCalledWith(expect.anything(), {
      idempotencyKey: `deposit:${DEPOSIT}:checkout`,
    });
    expect(stripe.checkout.sessions.expire).toHaveBeenCalledWith('cs_test_Abc');
    expect(rpcNames()).toEqual([]);
    expect(revalidatePath).toHaveBeenCalledWith(`/jobs/${JOB}`);
  });

  it('answers as for nothing when the deposit is not of the company', async () => {
    supabase.respond('deposits.select', { data: null });

    expect(await cancel()).toEqual(NOT_FOUND);
    expect(stripeCalls()).toEqual([]);
    expect(supabase.queries[0].filters).toHaveProperty('company_id', COMPANY_ID);
  });

  it.each(['paid', 'expired', 'released', 'refunded'])(
    'leaves a %s deposit alone',
    async (status) => {
      signedInAs('manager', { status });

      expect(await cancel()).toEqual(TOO_LATE);
      expect(stripeCalls()).toEqual([]);
    },
  );

  const answer = (error: string) => ({ ok: false, error });
  const UNKNOWN = answer('The payment provider did not answer. Try again in a moment.');
  const PAID = answer('This payment was already made.');
  const session = (status: string | null) => ({ id: 'cs_test_Abc', status, url: null });
  const createdAt = (age: number) => signedInAs('manager', { created_at: ago(age) });
  const nothingChanged = () => {
    expect(rpcNames()).toEqual([]);
    expect(revalidatePath).not.toHaveBeenCalled();
  };

  it('does not end a session that was paid', async () => {
    stripe.checkout.sessions.retrieve.mockResolvedValue(session('complete'));

    expect(await cancel()).toEqual(PAID);
    expect(stripe.checkout.sessions.expire).not.toHaveBeenCalled();
    expect(rpcNames()).toEqual([]);
  });

  it('is done for a session that has expired already, leaving the deposit to the event', async () => {
    stripe.checkout.sessions.retrieve.mockResolvedValue(session('expired'));

    expect(await cancel()).toEqual({ ok: true });
    expect(stripe.checkout.sessions.expire).not.toHaveBeenCalled();
    expect(rpcNames()).toEqual([]);
  });

  // Stripe refuses to expire what is not open: the session says what became of it.
  it.each([
    ['complete', PAID],
    ['expired', { ok: true }],
    ['open', UNKNOWN],
  ])('reads a session whose expiry is refused: %s', async (status, result) => {
    stripe.checkout.sessions.retrieve
      .mockResolvedValueOnce(session('open'))
      .mockResolvedValueOnce(session(status));
    stripe.checkout.sessions.expire.mockRejectedValue(stripeError('StripeInvalidRequestError'));

    expect(await cancel()).toEqual(result);
    expect(rpcNames()).toEqual([]);
    expect(String(logged.mock.calls)).not.toContain('acct_Secret');
  });

  const unknowns: [string, Error][] = [
    ['a connection error', stripeError('StripeConnectionError')],
    ['a timeout', Object.assign(new Error('timed out'), { name: 'TimeoutError' })],
    ['a server error', stripeError('StripeAPIError')],
  ];
  it.each(
    (['create', 'retrieve', 'expire'] as const).flatMap((call) =>
      unknowns.map(([what, error]) => [what, call, error] as const),
    ),
  )('changes nothing after %s of the %s call', async (_what, call, error) => {
    stripe.checkout.sessions[call].mockRejectedValue(error);

    expect(await cancel()).toEqual(UNKNOWN);
    nothingChanged();
    expect(String(logged.mock.calls)).not.toContain('acct_Secret');
  });

  it('changes nothing for a session without a status', async () => {
    stripe.checkout.sessions.retrieve.mockResolvedValue(session(null));

    expect(await cancel()).toEqual(UNKNOWN);
    nothingChanged();
  });

  it('says when a request that Stripe refuses can be closed, and closes nothing yet', async () => {
    stripe.checkout.sessions.create.mockRejectedValue(stripeError('StripeInvalidRequestError'));

    const result = await cancel();

    expect(result).toEqual(
      answer(
        expect.stringContaining('The payment provider refused this request. It can be closed'),
      ),
    );
    nothingChanged();
  });

  it.each([23 * HOUR, 24 * HOUR + 5 * 60_000 - 1000])(
    'asks neither Stripe nor the database about a request %i ms old, and says when to close it',
    async (age) => {
      createdAt(age);
      const closable = formatDateTime(closableAt(ago(age)).toISOString());

      expect(await cancel()).toEqual(answer(`This request can be closed from ${closable}.`));
      expect(stripeCalls()).toEqual([]);
      nothingChanged();
    },
  );

  it('still ends the session of a request just under 23 hours old', async () => {
    createdAt(23 * HOUR - 1000);

    expect(await cancel()).toEqual({ ok: true });
    expect(stripe.checkout.sessions.expire).toHaveBeenCalled();
  });

  it.each([
    [true, { ok: true }],
    [false, TOO_LATE],
  ])(
    'leaves a request older than 24 h 5 min to the database alone (closed: %s)',
    async (closed, result) => {
      createdAt(24 * HOUR + 5 * 60_000 + 1000);
      supabase.respondRpc('expire_deposit', { data: closed });

      expect(await cancel()).toEqual(result);
      expect(supabase.calls).toEqual([{ name: 'expire_deposit', args: { p_deposit_id: DEPOSIT } }]);
      expect(stripeCalls()).toEqual([]);
    },
  );

  it('fails when the database does', async () => {
    createdAt(25 * HOUR);
    supabase.respondRpc('expire_deposit', { error: { code: 'XX000', message: 'no' } });

    expect(await cancel()).toEqual(FAILED);
  });

  it('says that payments are not connected', async () => {
    vi.stubEnv('STRIPE_SECRET_KEY', '');

    expect(await cancel()).toEqual(NO_PAYMENTS);
    expect(supabase.log).toEqual([]);
  });
});

describe('releasePayout', () => {
  const account = { stripeAccount: 'acct_Test1' };

  it('reserves first, then pays out on the connected account and sends no id back', async () => {
    const order: string[] = [];
    stripe.payouts.create.mockImplementation(async () => {
      order.push(`payout after ${rpcNames().join()}`);
      return { id: 'po_Test1' };
    });

    expect(await release()).toEqual({ ok: true });

    expect(order).toEqual(['payout after release_deposit']);
    expect(stripe.payouts.create).toHaveBeenCalledWith(
      { amount: 13545, currency: 'eur', metadata: { deposit_id: DEPOSIT, payout_epoch: '2' } },
      { ...account, idempotencyKey: `deposit:${DEPOSIT}:payout:2` },
    );
    expect(supabase.calls).toEqual([{ name: 'release_deposit', args: { p_deposit_id: DEPOSIT } }]);
    expect(supabase.writes()).toEqual([]);
    expect(revalidatePath).toHaveBeenCalledWith(`/jobs/${JOB}`);
  });

  // A refund can land between the reservation and the payout: the database cannot stop that one.
  it('creates no payout when the payment was refunded meanwhile', async () => {
    signedInAs('manager', { status: 'released', refunded_at: '2027-01-01T11:00:00+00:00' });

    expect(await release()).toEqual({
      ok: false,
      error: 'This payment was refunded, so there is no payout.',
    });
    expect(rpcNames()).toEqual(['release_deposit']);
    expect(stripeCalls()).toEqual([]);
    expect(revalidatePath).toHaveBeenCalledWith(`/jobs/${JOB}`);
  });

  it('asks Stripe nothing when the database reserves nothing', async () => {
    supabase.respondRpc('release_deposit', { data: null });

    expect(await release()).toEqual(NOT_RELEASED);
    expect(stripeCalls()).toEqual([]);
  });

  it.each([
    [{ error: { code: '23514', message: 'job is not done' } }, NOT_DONE],
    [{ error: { code: 'XX000', message: 'no' } }, FAILED],
  ])('says why the database refused: %o', async (answer, result) => {
    supabase.respondRpc('release_deposit', answer);

    expect(await release()).toEqual(result);
    expect(stripeCalls()).toEqual([]);
  });

  it('does not ask for a payout that the balance cannot cover', async () => {
    stripe.balance.retrieve.mockResolvedValue({ available: [{ currency: 'eur', amount: 13544 }] });

    expect(await release()).toEqual(NOT_AVAILABLE);
    expect(stripe.balance.retrieve).toHaveBeenCalledWith({}, account);
    expect(stripe.payouts.create).not.toHaveBeenCalled();
    expect(revalidatePath).toHaveBeenCalled();
  });

  it('pays when the balance covers it', async () => {
    stripe.balance.retrieve.mockResolvedValue({ available: [{ currency: 'eur', amount: 13545 }] });

    expect(await release()).toEqual({ ok: true });
    expect(stripe.payouts.create).toHaveBeenCalled();
  });

  it('counts a balance without a euro entry as nothing', async () => {
    stripe.balance.retrieve.mockResolvedValue({ available: [{ currency: 'usd', amount: 99_999 }] });

    expect(await release()).toEqual(NOT_AVAILABLE);
    expect(stripe.payouts.create).not.toHaveBeenCalled();
  });

  // stripe-mock's balance has no euro entry.
  it('pays without a euro entry when a mock is configured', async () => {
    vi.stubEnv('STRIPE_API_HOST', '127.0.0.1');
    stripe.balance.retrieve.mockResolvedValue({ available: [{ currency: 'usd', amount: 0 }] });

    expect(await release()).toEqual({ ok: true });
    expect(stripe.payouts.create).toHaveBeenCalled();
  });

  it('creates no payout for a charge that Stripe says was refunded', async () => {
    stripe.paymentIntents.retrieve.mockResolvedValue({ latest_charge: { refunded: true } });

    expect(await release()).toEqual({
      ok: false,
      error: 'This payment was refunded. Nothing can be paid out.',
    });
    expect(stripe.paymentIntents.retrieve).toHaveBeenCalledWith('pi_Test1', {
      expand: ['latest_charge'],
    });
    expect(stripe.payouts.create).not.toHaveBeenCalled();
    expect(supabase.writes()).toEqual([]);
  });

  it.each([null, 'ch_Test1'])(
    'pays nothing when the charge is not to be seen (%s)',
    async (one) => {
      stripe.paymentIntents.retrieve.mockResolvedValue({ latest_charge: one });

      expect(await release()).toEqual(NO_ANSWER);
      expect(stripe.payouts.create).not.toHaveBeenCalled();
    },
  );

  it('pays nothing when the charge cannot be asked for', async () => {
    stripe.paymentIntents.retrieve.mockRejectedValue(stripeError('StripeConnectionError'));

    expect(await release()).toEqual(NO_ANSWER);
    expect(stripe.payouts.create).not.toHaveBeenCalled();
  });

  it.each([{ stripe_payment_intent_id: null }, { released_at: null }])(
    'pays nothing for a deposit that cannot be checked: %o',
    async (values) => {
      signedInAs('manager', { status: 'released', ...values });

      expect(await release()).toEqual(FAILED);
      expect(stripeCalls()).toEqual([]);
    },
  );

  it('finds a payout of this deposit and epoch on a later page', async () => {
    const others = Array.from({ length: 100 }, () => ({ metadata: null }));
    stripe.payouts.list.mockReturnValue(
      pages(others, [{ metadata: { deposit_id: DEPOSIT, payout_epoch: '2' } }]),
    );

    expect(await release()).toEqual({ ok: true });
    expect(stripe.payouts.create).not.toHaveBeenCalled();
  });

  // Stripe forgets an idempotency key after a day, which is less than a payout can take.
  it('does not pay again what a payout of this deposit and epoch already carries', async () => {
    stripe.payouts.list.mockReturnValue(
      pages([{ metadata: { deposit_id: DEPOSIT, payout_epoch: '2' } }]),
    );
    stripe.balance.retrieve.mockResolvedValue({ available: [{ currency: 'eur', amount: 0 }] });

    expect(await release()).toEqual({ ok: true });
    // From a minute before the release: a payout of this attempt cannot be older.
    const created = { gte: Date.parse('2027-01-01T11:59:00Z') / 1000 };
    expect(stripe.payouts.list).toHaveBeenCalledWith({ limit: 100, created }, account);
    expect(stripe.payouts.create).not.toHaveBeenCalled();
  });

  it('pays after a payout of an earlier epoch, or of another deposit', async () => {
    stripe.payouts.list.mockReturnValue(
      pages([
        { metadata: { deposit_id: DEPOSIT, payout_epoch: '1' } },
        { metadata: { deposit_id: 'another', payout_epoch: '2' } },
        { metadata: null },
      ]),
    );

    await release();

    expect(stripe.payouts.create).toHaveBeenCalled();
  });

  it.each([
    ['StripeInvalidRequestError', 'balance_insufficient', NOT_AVAILABLE],
    ['StripeAPIError', undefined, NO_ANSWER],
  ])('keeps the reservation when Stripe answers %s', async (type, code, answer) => {
    stripe.payouts.create.mockRejectedValue(stripeError(type, code));

    expect(await release()).toEqual(answer);
    expect(rpcNames()).toEqual(['release_deposit']);
    expect(String(logged.mock.calls)).not.toContain('acct_Secret');
    expect(revalidatePath).toHaveBeenCalled();
  });

  it('pays nothing when the deposit cannot be read', async () => {
    supabase.respond('deposits.select', { data: null });

    expect(await release()).toEqual(FAILED);
    expect(stripeCalls()).toEqual([]);
  });

  it('says that payments are not connected', async () => {
    vi.stubEnv('STRIPE_SECRET_KEY', '');

    expect(await release()).toEqual(NO_PAYMENTS);
    expect(supabase.calls).toEqual([]);
  });
});
