'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import type Stripe from 'stripe';
import type { ActionResult } from '@/lib/action-result';
import { clientAddress } from '@/lib/client-address';
import { authorize, failed, invalid, NOT_ALLOWED, NOT_FOUND, parseForm } from '@/lib/server-action';
import { formatDateTime } from '@/lib/format';
import { checkoutSession, forgetCheckoutSession } from '@/lib/stripe/checkout';
import { createStripe } from '@/lib/stripe/client';
import { isMocked, stripeConfig, type StripeConfig } from '@/lib/stripe/config';
import { closableAt, isStale, payoutKey, payoutParams } from '@/lib/stripe/deposits';
import { stripeErrorCode } from '@/lib/stripe/errors';
import { createClient } from '@/lib/supabase/server';
import { createFileLimit, fileLimitScale } from '../files/limits';
import { readDeposit, type DepositRow } from './database';
import { AMOUNT_ERROR, depositIdSchema, requestDepositSchema } from './schemas';

// The database decides what a deposit is and what may happen to it; Stripe is called with what
// it holds, never with an amount, account or Stripe id from the browser. Only verified events of
// Stripe move a deposit on, so nothing here records what Stripe answered.

const refuse = (error: string) => ({ ok: false as const, error });

const TOO_MANY = refuse('Too many requests. Try again in a minute.');
const NOT_CONNECTED = refuse('Payments are not connected in this demo yet.');
const NO_ANSWER = refuse('The payment provider did not answer. Try again.');
const SAVED_NOT_ANSWERED = refuse(
  'The payment provider did not answer. The request is saved: reload the page to try again.',
);
const STILL_NO_ANSWER = refuse('The payment provider did not answer. Try again in a moment.');
const ALREADY_PAID = refuse('This payment was already made.');
const TOO_LATE = refuse('This deposit can no longer be cancelled. Reload the page.');
const NOT_RELEASED = refuse('This payout could not be released. Reload the page.');
const NOT_DONE = refuse('The payout can be released when the job is done.');
const NOT_AVAILABLE = refuse("The funds are not available on the subcontractor's balance yet.");
const REFUNDED = refuse('This payment was refunded, so there is no payout.');
const REFUNDED_AT_STRIPE = refuse('This payment was refunded. Nothing can be paid out.');
const IN_PROGRESS = refuse('This job already has a deposit in progress.');

const perMinute = (limit: number) => createFileLimit(limit * fileLimitScale());
const limits = { request: perMinute(5), cancel: perMinute(10), release: perMinute(10) };

/** Counts the call, so it is asked once, before anything is read or stored. */
const overLimit = async (limit: (typeof limits)['request'], userId: string) =>
  !limit(userId, clientAddress(await headers()));

function requestRefusal(error: { code: string; message: string }): ActionResult {
  const { code, message } = error;
  if (message === 'job is cancelled') {
    return refuse('A deposit cannot be requested for a cancelled job.');
  }
  if (message === 'subcontractor has no connected account') {
    return refuse('This subcontractor has no payout account yet.');
  }
  if (code === '23505') return IN_PROGRESS;
  if (code === 'P0003') {
    return refuse("This company has reached today's limit of deposit requests.");
  }
  if (message.includes('deposits_amount_minor_check')) return invalid({ amount: [AMOUNT_ERROR] });
  return failed('Requesting a deposit', error);
}

export type DepositRequestResult =
  { ok: true; url: string | null } | Extract<ActionResult, { ok: false }>;

export async function requestDeposit(
  _previous: ActionResult | null,
  formData: FormData,
): Promise<DepositRequestResult | ActionResult> {
  const input = parseForm(requestDepositSchema, formData);
  if ('failure' in input) return input.failure;
  const session = await authorize('deposit:manage');
  if (!session) return NOT_ALLOWED;
  if (await overLimit(limits.request, session.userId)) return TOO_MANY;
  const config = stripeConfig();
  if (!config) return NOT_CONNECTED;

  const { jobId, subcontractorId, amount } = input.data;
  const supabase = await createClient({ canPersist: true });
  const requested = await supabase.rpc('request_deposit', {
    p_job_id: jobId,
    p_subcontractor_id: subcontractorId,
    p_amount_minor: amount,
  });
  if (requested.error) return requestRefusal(requested.error);
  if (!requested.data) return NOT_FOUND;
  revalidatePath(`/jobs/${jobId}`);

  const deposit = await readDeposit(supabase, session.companyId, requested.data);
  if (!deposit.data) return failed('Reading a new deposit', deposit.error);
  // Without an answer the request stays open: the panel makes the same call again.
  const checkout = await checkoutSession(createStripe(config), config, deposit.data);
  return checkout.kind === 'session' ? { ok: true, url: checkout.session.url } : SAVED_NOT_ANSWERED;
}

const closableFrom = (createdAt: string) => formatDateTime(closableAt(createdAt).toISOString());

/** Null once the session can no longer be paid; otherwise what to tell the manager. */
async function expireSession(stripe: Stripe, id: string) {
  try {
    await stripe.checkout.sessions.expire(id);
    return null;
  } catch (error) {
    console.error('Expiring a Checkout Session failed:', stripeErrorCode(error));
    if ((error as { type?: unknown }).type !== 'StripeInvalidRequestError') return STILL_NO_ANSWER;
  }
  // Refused because it is no longer open: the session says what became of it.
  try {
    const { status } = await stripe.checkout.sessions.retrieve(id);
    if (status === 'complete') return ALREADY_PAID;
    return status === 'expired' ? null : STILL_NO_ANSWER;
  } catch (error) {
    console.error('Reading a Checkout Session failed:', stripeErrorCode(error));
    return STILL_NO_ANSWER;
  }
}

/**
 * Ends the Checkout Session of a pending deposit at Stripe. Null when nothing can be paid on it
 * any more; Stripe's event then closes the deposit.
 */
async function endSession(config: StripeConfig, deposit: DepositRow) {
  const stripe = createStripe(config);
  // The state of the session as it is now, not as the page last saw it.
  forgetCheckoutSession(deposit.id);
  const lookup = await checkoutSession(stripe, config, deposit);
  if (lookup.kind === 'refused') {
    return refuse(
      `The payment provider refused this request. It can be closed from ${closableFrom(deposit.created_at)}.`,
    );
  }
  if (lookup.kind !== 'session') return STILL_NO_ANSWER;

  const { id, status } = lookup.session;
  if (status === 'complete') return ALREADY_PAID;
  if (status === 'expired') return null;
  if (status !== 'open') return STILL_NO_ANSWER;
  const failure = await expireSession(stripe, id);
  if (!failure) forgetCheckoutSession(deposit.id);
  return failure;
}

export async function cancelDeposit(
  _previous: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const input = parseForm(depositIdSchema, formData);
  if ('failure' in input) return input.failure;
  const session = await authorize('deposit:manage');
  if (!session) return NOT_ALLOWED;
  if (await overLimit(limits.cancel, session.userId)) return TOO_MANY;
  const config = stripeConfig();
  if (!config) return NOT_CONNECTED;

  const supabase = await createClient({ canPersist: true });
  const deposit = await readDeposit(supabase, session.companyId, input.data.id);
  if (deposit.error) return failed('Reading a deposit', deposit.error);
  if (!deposit.data) return NOT_FOUND;
  if (deposit.data.status !== 'pending') return TOO_LATE;

  const { id, job_id: jobId, created_at: createdAt } = deposit.data;
  if (isStale(createdAt)) {
    // Stripe is not asked any more: the database closes it once no session of it can be alive.
    if (Date.now() <= closableAt(createdAt).getTime()) {
      return refuse(`This request can be closed from ${closableFrom(createdAt)}.`);
    }
    const closed = await supabase.rpc('expire_deposit', { p_deposit_id: id });
    if (closed.error) return failed('Expiring a deposit', closed.error);
    if (!closed.data) return TOO_LATE;
  } else {
    const failure = await endSession(config, deposit.data);
    if (failure) return failure;
  }

  revalidatePath(`/jobs/${jobId}`);
  return { ok: true };
}

/** Whether Stripe still holds the money of the payment. Null when it cannot be told. */
async function chargeRefunded(stripe: Stripe, paymentIntentId: string): Promise<boolean | null> {
  const intent = await stripe.paymentIntents.retrieve(paymentIntentId, {
    expand: ['latest_charge'],
  });
  const charge = intent.latest_charge;
  return charge && typeof charge !== 'string' ? charge.refunded : null;
}

/** Stripe forgets an idempotency key after a day: a later press must find the payout made. */
async function payoutExists(
  stripe: Stripe,
  account: { stripeAccount: string },
  attempt: { depositId: string; epoch: number; releasedAt: string },
): Promise<boolean> {
  // No payout of this attempt is older than its reservation; a minute for the clocks to differ.
  const gte = Math.floor(Date.parse(attempt.releasedAt) / 1000) - 60;
  // Every page of them: the SDK asks for the next one as the loop reaches it.
  for await (const { metadata } of stripe.payouts.list({ limit: 100, created: { gte } }, account)) {
    if (
      metadata?.deposit_id === attempt.depositId &&
      metadata.payout_epoch === String(attempt.epoch)
    ) {
      return true;
    }
  }
  return false;
}

export async function releasePayout(
  _previous: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const input = parseForm(depositIdSchema, formData);
  if ('failure' in input) return input.failure;
  const session = await authorize('deposit:manage');
  if (!session) return NOT_ALLOWED;
  if (await overLimit(limits.release, session.userId)) return TOO_MANY;
  const config = stripeConfig();
  if (!config) return NOT_CONNECTED;

  const { id } = input.data;
  const supabase = await createClient({ canPersist: true });
  // Reserved before any money moves. A released deposit answers with the same epoch again.
  const reserved = await supabase.rpc('release_deposit', { p_deposit_id: id });
  if (reserved.error?.message === 'job is not done') return NOT_DONE;
  if (reserved.error) return failed('Releasing a deposit', reserved.error);
  const epoch = reserved.data;
  if (epoch === null) return NOT_RELEASED;

  const deposit = await readDeposit(supabase, session.companyId, id);
  if (!deposit.data) return failed('Reading a released deposit', deposit.error);
  revalidatePath(`/jobs/${deposit.data.job_id}`);
  // A refund can arrive after the reservation: the database records it, and no payout is made.
  if (deposit.data.refunded_at) return REFUNDED;

  const { stripe_payment_intent_id: intentId, released_at: releasedAt } = deposit.data;
  // Both are written by the time a deposit is released.
  if (!intentId || !releasedAt) return failed('Checking a released deposit', null);

  const stripe = createStripe(config);
  const account = { stripeAccount: deposit.data.stripe_account_id };
  const params = payoutParams(deposit.data, epoch);
  try {
    // A refund that the database has not heard of yet.
    const refunded = await chargeRefunded(stripe, intentId);
    if (refunded === null) {
      console.error('Creating a payout failed: the charge cannot be read');
      return NO_ANSWER;
    }
    if (refunded) return REFUNDED_AT_STRIPE;
    if (await payoutExists(stripe, account, { depositId: id, epoch, releasedAt })) {
      return { ok: true };
    }

    // Stripe also remembers a refusal under the key, so what it does not have is not asked for.
    const balance = await stripe.balance.retrieve({}, account);
    const available = balance.available.find(({ currency }) => currency === params.currency);
    // No entry is no money. stripe-mock's balance has none in euros, whatever was paid.
    const short = available ? available.amount < params.amount : !isMocked(config.apiHost);
    if (short) return NOT_AVAILABLE;

    await stripe.payouts.create(params, { ...account, idempotencyKey: payoutKey(id, epoch) });
  } catch (error) {
    console.error('Creating a payout failed:', stripeErrorCode(error));
    const insufficient = (error as { code?: unknown }).code === 'balance_insufficient';
    return insufficient ? NOT_AVAILABLE : NO_ANSWER;
  }
  return { ok: true };
}
