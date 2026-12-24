/**
 * The Stripe webhook and the database functions behind a deposit, over plain HTTP: what moves a
 * deposit, and everything that must not.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { schemaErrors } from '../scripts/verify-deployment.mjs';
import {
  api,
  call,
  delivery,
  depositsOfJob,
  expectNoRight,
  expectOutcome,
  markDone,
  newDeposit,
  newJob,
  readDeposit,
  select,
  stripeEvent,
  SUBCONTRACTOR,
  webhookUrl,
  type Deposit,
  type StripeEvent,
} from './deposit-helpers';
import { expect, test } from './fixtures';
import { uniqueMarker } from './helpers';
import { companyId, type Caller } from './job-files-helpers';
import { expectAnswer } from './webhook-helpers';

/** Signed in, but not the office that manages Fixwell's money. */
const OUTSIDERS: Caller[] = ['fixwell.dispatcher', 'fixwell.tech1', 'harbourline.manager'];
// The admins' password is not published: they are not among the callers.
const EVERYONE: Caller[] = ['fixwell.manager', ...OUTSIDERS, 'anon'];

test('a deposit is moved only by a signature of Stripe and by the office of its company', async ({
  request,
}) => {
  const job = await newJob(request, 'fixwell');
  const spare = await newJob(request, 'fixwell');
  const pending = await newDeposit(request, 'fixwell', job.id);
  const byId = { id: `eq.${pending.id}` };
  const now = () => readDeposit(request, 'fixwell', pending.id);
  const paid = stripeEvent('checkout.session.completed', pending);

  await test.step('forged, altered, stale, oversized and wrongly sent requests', async () => {
    const signed = delivery(paid);
    const altered = signed.data.replace('"amount_total":15000', '"amount_total":15001');
    expect(altered).not.toBe(signed.data);
    const unsigned = Object.fromEntries(
      Object.entries(signed.headers).filter(([name]) => name !== 'Stripe-Signature'),
    );
    const forged = {
      'no signature': { data: signed.data, headers: unsigned },
      'a wrong secret': delivery(paid, { badSignature: true }),
      'a body altered after signing': { ...delivery(paid), data: altered },
      'an old timestamp': delivery(paid, { stale: true }),
    };
    for (const [what, options] of Object.entries(forged)) {
      const response = await request.post(webhookUrl(), options);
      expect(response.status(), what).toBe(400);
      expect(await response.json(), what).toEqual({ error: 'invalid_signature' });
      expect(await now(), what).toEqual(pending);
    }

    await expectAnswer(await request.get(webhookUrl()), 405, { error: 'method_not_allowed' });
    // Signed, so that the size alone is what refuses it.
    const large = delivery({ ...paid, padding: 'x'.repeat(64 * 1024) } as StripeEvent);
    await expectAnswer(await request.post(webhookUrl(), large), 413, {
      error: 'payload_too_large',
    });
    expect(await now()).toEqual(pending);
  });

  await test.step('nobody else requests, closes or reads it', async () => {
    const asking = {
      p_job_id: spare.id,
      p_subcontractor_id: SUBCONTRACTOR.fixwell.id,
      p_amount_minor: 15_000,
    };
    const closing = { p_deposit_id: pending.id };
    for (const caller of OUTSIDERS) {
      expect(await call(request, caller, 'request_deposit', asking), caller).toBeNull();
      expect(await call(request, caller, 'expire_deposit', closing), caller).toBe(false);
      expect(await call(request, caller, 'release_deposit', closing), caller).toBeNull();
    }
    for (const [name, data] of [
      ['request_deposit', asking],
      ['expire_deposit', closing],
      ['release_deposit', closing],
    ] as const) {
      const response = await api(request, 'anon', 'POST', `rpc/${name}`, { data });
      await expectNoRight(response, 'anon', name);
    }
    // Its Checkout Session can still be paid: 24 hours and 5 minutes have to pass.
    expect(await call(request, 'fixwell.manager', 'expire_deposit', closing)).toBe(false);

    for (const caller of ['fixwell.tech1', 'harbourline.manager'] as const) {
      expect(await select(request, caller, 'deposits', byId), caller).toEqual([]);
    }
    expect(await depositsOfJob(request, 'fixwell', spare.id)).toEqual([]);
    expect(await now()).toEqual(pending);
  });

  await test.step('no role calls what only the server may, or writes the tables', async () => {
    const functions = {
      apply_stripe_event: {
        p_event_id: paid.id,
        p_type: paid.type,
        p_account: null,
        p_livemode: false,
        p_object: paid.data.object,
      },
      set_subcontractor_account: {
        p_subcontractor_id: SUBCONTRACTOR.fixwell.id,
        p_stripe_account_id: `acct_${randomUUID().replaceAll('-', '')}`,
      },
      claim_outbound_events: { p_limit: 1 },
      finish_outbound_event: { p_id: randomUUID(), p_delivered: true },
    };
    const subcontractor = { id: `eq.${SUBCONTRACTOR.fixwell.id}` };
    const before = await select(request, 'fixwell.manager', 'subcontractors', subcontractor);
    for (const caller of EVERYONE) {
      for (const [name, data] of Object.entries(functions)) {
        const response = await api(request, caller, 'POST', `rpc/${name}`, { data });
        await expectNoRight(response, caller, name);
      }
      const writes = [
        ['PATCH', 'deposits', byId, { status: 'paid' }],
        ['PATCH', 'deposits', byId, { stripe_payment_intent_id: 'pi_mine' }],
        ['POST', 'deposits', {}, { ...pending, id: randomUUID(), job_id: spare.id }],
        ['DELETE', 'deposits', byId, undefined],
        ['PATCH', 'subcontractors', subcontractor, { stripe_account_id: 'acct_mine' }],
      ] as const;
      for (const [method, table, params, data] of writes) {
        const response = await api(request, caller, method, table, { params, data });
        await expectNoRight(response, caller, `${method} ${table}`);
      }
    }
    expect(await select(request, 'fixwell.manager', 'subcontractors', subcontractor)).toEqual(
      before,
    );
    expect(await now()).toEqual(pending);
  });

  // The very event that was refused above: the forged attempts did not even use up its id.
  await expectOutcome(request, paid, 'applied');
  await markDone(request, 'fixwell', job.id);
  const release = { p_deposit_id: pending.id };

  await test.step('nobody else releases it once it is paid and the job done', async () => {
    const held = await now();
    expect(held.status).toBe('paid');
    for (const caller of OUTSIDERS) {
      expect(await call(request, caller, 'release_deposit', release), caller).toBeNull();
    }
    expect(await now()).toEqual(held);
    expect(await call(request, 'fixwell.manager', 'release_deposit', release)).toBe(1);
    expect((await now()).status).toBe('released');
  });

  await test.step('a refund recorded after the release blocks every later payout', async () => {
    await expectOutcome(request, stripeEvent('charge.refunded', await now()), 'applied');
    const refunded = await now();
    expect(refunded.status).toBe('released');
    expect(refunded.refunded_at).not.toBeNull();
    expect(await call(request, 'fixwell.manager', 'release_deposit', release)).toBeNull();
    expect(await now()).toEqual(refunded);

    // Refunded, the deposit no longer holds its job: a new one can be requested.
    expect((await newDeposit(request, 'fixwell', job.id)).status).toBe('pending');

    await expectOutcome(request, stripeEvent('payout.canceled', refunded), 'applied');
    expect((await now()).status).toBe('refunded');
    expect(await call(request, 'fixwell.manager', 'release_deposit', release)).toBeNull();
  });
});

test('an event that does not match changes nothing, and a matching one applies once', async ({
  request,
}) => {
  // The job's inquiry has a name, an email address and a phone number to leave out.
  const marker = uniqueMarker();
  const personal = {
    customer_name: `${marker} Quill`,
    customer_email: `quill.${marker.slice(4)}@example.com`,
    customer_phone: '555-0142',
  };
  const inquiry = await api(request, 'harbourline.manager', 'POST', 'inquiries', {
    data: {
      company_id: companyId('harbourline'),
      source: 'form',
      service_type: 'plumbing',
      message: `Message of ${marker}`,
      ...personal,
    },
  });
  expect(inquiry.status(), 'creating an inquiry').toBe(201);
  const [{ id: inquiryId }] = (await inquiry.json()) as [{ id: string }];
  const job = await newJob(request, 'harbourline', { inquiryId });
  const deposit = await newDeposit(request, 'harbourline', job.id);
  // Of the same amount.
  const otherJob = await newJob(request, 'harbourline');
  const other = await newDeposit(request, 'harbourline', otherJob.id);
  const both = async () => [
    await readDeposit(request, 'harbourline', deposit.id),
    await readDeposit(request, 'harbourline', other.id),
  ];
  const announced = () =>
    select<{ type: string; payload: { data: Record<string, unknown> } }>(
      request,
      'harbourline.manager',
      'outbound_events',
      { 'payload->data->>deposit_id': `eq.${deposit.id}` },
    );

  const event = (options?: Parameters<typeof stripeEvent>[2]) =>
    stripeEvent('checkout.session.completed', deposit, options);
  const mismatches = {
    'another amount': event({ overrides: [['amount_total', '1']] }),
    'another currency': event({ overrides: [['currency', 'usd']] }),
    "another deposit's reference": event({ overrides: [['client_reference_id', other.id]] }),
    'no deposit id in the metadata': event({ overrides: [['metadata', '{}']] }),
    'a connected account': event({ account: deposit.stripe_account_id }),
    'live mode': { ...event(), livemode: true },
  };
  for (const [what, forged] of Object.entries(mismatches)) {
    await test.step(what, async () => {
      await expectOutcome(request, forged, 'mismatch');
      expect(await both()).toEqual([deposit, other]);
    });
  }
  expect(await announced()).toEqual([]);

  const paid = delivery(event());
  const first = await request.post(webhookUrl(), paid);
  await expectAnswer(first, 200, { received: true, outcome: 'applied' });
  const [held] = await both();
  expect(held!.status).toBe('paid');
  const again = await request.post(webhookUrl(), paid);
  await expectAnswer(again, 200, { received: true, outcome: 'duplicate' });
  expect(await both()).toEqual([held, other]);

  const events = await announced();
  expect(events).toHaveLength(1);
  expect(events[0]!.type).toBe('deposit.paid');
  const schema = JSON.parse(readFileSync('contracts/deposit.paid.json', 'utf8'));
  expect(schemaErrors(schema, events[0]!.payload)).toEqual([]);
  // "E2E 1a2b3c4d Quill", masked to the initials of its first two words.
  expect(events[0]!.payload.data.customer).toMatch(/^E\*\*\* [A-Z]?\*\*\*$/);
  const text = JSON.stringify(events[0]!.payload);
  for (const value of [...Object.values(personal), marker, 'Quill']) {
    expect(text).not.toContain(value);
  }
});

test('payouts and refunds move a paid deposit only when they match and are in order', async ({
  request,
}) => {
  const job = await newJob(request, 'harbourline');
  const pending = await newDeposit(request, 'harbourline', job.id);
  const now = () => readDeposit(request, 'harbourline', pending.id);
  const release = () =>
    call(request, 'harbourline.manager', 'release_deposit', { p_deposit_id: pending.id });

  /** Sends an event and expects the deposit to be left exactly as it was. */
  async function refused(
    outcome: 'mismatch' | 'out_of_order',
    type: string,
    options?: Parameters<typeof stripeEvent>[2],
  ) {
    const before: Deposit = await now();
    await expectOutcome(request, stripeEvent(type, before, options), outcome);
    expect(await now(), `${type} ${JSON.stringify(options ?? {})}`).toEqual(before);
  }
  const applied = async (type: string) => {
    await expectOutcome(request, stripeEvent(type, await now()), 'applied');
    return now();
  };

  expect((await applied('checkout.session.completed')).status).toBe('paid');
  await refused('out_of_order', 'payout.paid');
  await refused('out_of_order', 'checkout.session.expired');

  await markDone(request, 'harbourline', job.id);
  expect(await release()).toBe(1);
  const another = `acct_${randomUUID().replaceAll('-', '')}`;
  await refused('mismatch', 'payout.paid', { account: another });
  await refused('mismatch', 'payout.paid', { overrides: [['metadata.payout_epoch', '2']] });
  await refused('mismatch', 'payout.paid', { overrides: [['amount', '15000']] });

  expect((await applied('payout.paid')).status).toBe('paid_out');
  const returned = await applied('payout.failed');
  expect(returned).toMatchObject({ status: 'paid', payout_epoch: 2, stripe_payout_id: null });
  expect(returned.returned_at).not.toBeNull();

  expect(await release()).toBe(2);
  // The payout of the first attempt says nothing about the second.
  await refused('mismatch', 'payout.paid', { overrides: [['metadata.payout_epoch', '1']] });
  expect(await applied('payout.failed')).toMatchObject({ status: 'paid', payout_epoch: 3 });

  const refunded = await applied('charge.refunded');
  expect(refunded.status).toBe('refunded');
  expect(await release()).toBeNull();
  expect(await now()).toEqual(refunded);
});

test('a payment that arrives after its request was closed is kept apart, to be refunded', async ({
  request,
}) => {
  const job = await newJob(request, 'harbourline');
  const pending = await newDeposit(request, 'harbourline', job.id);
  const now = () => readDeposit(request, 'harbourline', pending.id);

  await expectOutcome(request, stripeEvent('checkout.session.expired', pending), 'applied');
  expect((await now()).status).toBe('expired');
  await expectOutcome(request, stripeEvent('checkout.session.completed', pending), 'applied');
  const late = await now();
  expect(late.status).toBe('paid_late');
  expect(
    await select(request, 'harbourline.manager', 'outbound_events', {
      'payload->data->>deposit_id': `eq.${pending.id}`,
    }),
  ).toEqual([]);

  // Done or not, nothing of it can be paid out.
  await markDone(request, 'harbourline', job.id);
  expect(
    await call(request, 'harbourline.manager', 'release_deposit', { p_deposit_id: pending.id }),
  ).toBeNull();
  expect(await now()).toEqual(late);
  expect((await newDeposit(request, 'harbourline', job.id)).status).toBe('pending');

  await expectOutcome(request, stripeEvent('charge.refunded', late), 'applied');
  expect((await now()).status).toBe('refunded');
});
