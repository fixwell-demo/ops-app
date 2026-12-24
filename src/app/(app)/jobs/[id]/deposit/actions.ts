'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import type { ActionResult } from '@/lib/action-result';
import { clientAddress } from '@/lib/client-address';
import { authorize, failed, invalid, NOT_ALLOWED, NOT_FOUND, parseForm } from '@/lib/server-action';
import { checkoutSession, forgetCheckoutSession } from '@/lib/stripe/checkout';
import { createStripe } from '@/lib/stripe/client';
import { stripeConfig } from '@/lib/stripe/config';
import { payoutKey, payoutParams } from '@/lib/stripe/deposits';
import { stripeErrorCode } from '@/lib/stripe/errors';
import { createClient } from '@/lib/supabase/server';
import { createFileLimit, fileLimitScale } from '../files/limits';
import { readDeposit } from './database';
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
const NOT_CLOSABLE_YET = refuse(
  'The payment provider did not answer. This request can be closed 35 minutes after it was made.',
);
const TOO_LATE = refuse('This deposit can no longer be cancelled. Reload the page.');
const NOT_RELEASED = refuse('This payout could not be released. Reload the page.');
const NOT_DONE = refuse('The payout can be released when the job is done.');
const NOT_AVAILABLE = refuse("The funds are not available on the subcontractor's balance yet.");
const REFUNDED = refuse('This payment was refunded, so there is no payout.');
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
  return checkout ? { ok: true, url: checkout.url } : SAVED_NOT_ANSWERED;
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

  const { id, job_id: jobId } = deposit.data;
  const stripe = createStripe(config);
  // The state of the session as it is now, not as the page last saw it.
  forgetCheckoutSession(id);
  const checkout = await checkoutSession(stripe, config, deposit.data);
  if (checkout?.status === 'complete') return TOO_LATE;

  if (checkout?.status === 'open') {
    try {
      await stripe.checkout.sessions.expire(checkout.id);
    } catch (error) {
      console.error('Expiring a Checkout Session failed:', stripeErrorCode(error));
      const refused = (error as { type?: unknown }).type === 'StripeInvalidRequestError';
      return refused ? TOO_LATE : NO_ANSWER;
    }
    // The deposit changes when Stripe's event arrives.
    forgetCheckoutSession(id);
  } else {
    // Nothing left to pay, or nothing to be had: the database closes it once it is old enough.
    const closed = await supabase.rpc('expire_deposit', { p_deposit_id: id });
    if (closed.error) return failed('Expiring a deposit', closed.error);
    if (!closed.data && !checkout) return NOT_CLOSABLE_YET;
  }

  revalidatePath(`/jobs/${jobId}`);
  return { ok: true };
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

  const stripe = createStripe(config);
  const account = { stripeAccount: deposit.data.stripe_account_id };
  const params = payoutParams(deposit.data, epoch);
  try {
    // Stripe forgets an idempotency key after a day, less than a payout can take to be
    // confirmed: a later press must find the payout that was made.
    const payouts = await stripe.payouts.list({ limit: 100 }, account);
    const made = payouts.data.some(
      ({ metadata }) => metadata?.deposit_id === id && metadata.payout_epoch === String(epoch),
    );
    if (made) return { ok: true };

    // Stripe also remembers a refusal under the key, so what it does not have is not asked for.
    const balance = await stripe.balance.retrieve({}, account);
    const available = balance.available.find(({ currency }) => currency === params.currency);
    if (available && available.amount < params.amount) return NOT_AVAILABLE;

    await stripe.payouts.create(params, { ...account, idempotencyKey: payoutKey(id, epoch) });
  } catch (error) {
    console.error('Creating a payout failed:', stripeErrorCode(error));
    const short = (error as { code?: unknown }).code === 'balance_insufficient';
    return short ? NOT_AVAILABLE : NO_ANSWER;
  }
  return { ok: true };
}
