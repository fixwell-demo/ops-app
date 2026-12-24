/**
 * Deposits for the tests: jobs of their own, the database API with a demo user's own token, and
 * signed events as `npm run send:stripe-event` builds them. A job with a deposit cannot be
 * deleted, so these stay until the next reset, under titles no other test or run has.
 *
 * A company may request 20 deposits a day. One run of the suite requests three of Fixwell's and
 * three of Harbourline's: mind that before adding one.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { APIRequestContext, APIResponse } from '@playwright/test';
import { buildEvent, buildRequest } from '../scripts/send-stripe-event.mjs';
import { expect } from './fixtures';
import { uniqueMarker } from './helpers';
import { companyId, userId, type Caller, type Company } from './job-files-helpers';
import { expectAnswer, localEnv, newAddress, sessionOf, UUID } from './webhook-helpers';

// The first subcontractor of each company in supabase/seed.sql.
export const SUBCONTRACTOR: Record<Company, { id: string; name: string }> = {
  fixwell: { id: '11111111-6666-4000-8000-000000000001', name: 'Tideway Plumbing' },
  harbourline: { id: '22222222-6666-4000-8000-000000000001', name: 'Coastline Cleaning Crew' },
};

export type Deposit = {
  id: string;
  company_id: string;
  job_id: string;
  amount_minor: number;
  fee_minor: number;
  currency: string;
  status: string;
  stripe_account_id: string;
  stripe_checkout_session_id: string | null;
  stripe_payment_intent_id: string | null;
  stripe_payout_id: string | null;
  payout_epoch: number;
  returned_at: string | null;
  refunded_at: string | null;
};

/** A call of the database API as `caller`; `path` is a table or `rpc/<function>`. */
export async function api(
  request: APIRequestContext,
  caller: Caller,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  { params, data }: { params?: Record<string, string>; data?: Record<string, unknown> } = {},
): Promise<APIResponse> {
  const headers =
    caller === 'anon'
      ? { apikey: localEnv('SUPABASE_PUBLISHABLE_KEY') }
      : await sessionOf(request, caller);
  return request.fetch(`${localEnv('SUPABASE_URL')}/rest/v1/${path}`, {
    method,
    headers: { ...headers, Prefer: 'return=representation' },
    params,
    data,
  });
}

/** What a function answers to `caller`, who may call it. */
export async function call(
  request: APIRequestContext,
  caller: Caller,
  name: string,
  data: Record<string, unknown>,
): Promise<unknown> {
  const response = await api(request, caller, 'POST', `rpc/${name}`, { data });
  expect(response.status(), `${name} as ${caller}`).toBe(200);
  return response.json();
}

/** The database itself refuses the call: there is no such right. */
export async function expectNoRight(response: APIResponse, caller: Caller, what: string) {
  expect((await response.json()).code, `${what} as ${caller}`).toBe('42501');
  expect(response.status(), `${what} as ${caller}`).toBe(caller === 'anon' ? 401 : 403);
}

export async function select<Row = Record<string, unknown>>(
  request: APIRequestContext,
  caller: Caller,
  table: string,
  filter: Record<string, string>,
): Promise<Row[]> {
  const response = await api(request, caller, 'GET', table, {
    params: { select: '*', ...filter },
  });
  expect(response.status(), `reading ${table} as ${caller}`).toBe(200);
  return response.json();
}

export const depositsOfJob = (request: APIRequestContext, company: Company, jobId: string) =>
  select<Deposit>(request, `${company}.manager`, 'deposits', { job_id: `eq.${jobId}` });

export async function readDeposit(
  request: APIRequestContext,
  company: Company,
  id: string,
): Promise<Deposit> {
  const found = await select<Deposit>(request, `${company}.manager`, 'deposits', {
    id: `eq.${id}`,
  });
  expect(found, 'the deposit').toHaveLength(1);
  return found[0]!;
}

/** A job of its own, assigned to technician one. */
export async function newJob(
  request: APIRequestContext,
  company: Company,
  { inquiryId }: { inquiryId?: string } = {},
) {
  const id = randomUUID();
  const title = `${uniqueMarker()} Deposit job`;
  const response = await api(request, `${company}.manager`, 'POST', 'jobs', {
    data: {
      id,
      company_id: companyId(company),
      title,
      service_type: 'plumbing',
      status: 'assigned',
      address: '1 Test Quay, Northbay',
      assigned_to: userId(`${company}.tech1`),
      inquiry_id: inquiryId ?? null,
    },
  });
  expect(response.status(), 'creating a job').toBe(201);
  return { id, title, path: `/jobs/${id}` };
}

export async function markDone(request: APIRequestContext, company: Company, jobId: string) {
  const response = await api(request, `${company}.manager`, 'PATCH', 'jobs', {
    params: { id: `eq.${jobId}` },
    data: { status: 'done' },
  });
  expect(await response.json(), 'marking a job done').toHaveLength(1);
}

/** A request for 150.00, as the company's manager and through the database alone. */
export async function newDeposit(
  request: APIRequestContext,
  company: Company,
  jobId: string,
): Promise<Deposit> {
  const id = await call(request, `${company}.manager`, 'request_deposit', {
    p_job_id: jobId,
    p_subcontractor_id: SUBCONTRACTOR[company].id,
    p_amount_minor: 15_000,
  });
  expect(id, 'the new deposit').toMatch(UUID);
  return readDeposit(request, company, id as string);
}

export type StripeEvent = ReturnType<typeof buildEvent>;

/** An event about the deposit as it was read, with an id of its own. */
export function stripeEvent(
  type: string,
  deposit: Deposit,
  options: { overrides?: string[][]; account?: string } = {},
): StripeEvent {
  const fixture = JSON.parse(readFileSync(`fixtures/stripe/${type}.json`, 'utf8'));
  return buildEvent({ fixture, deposit, ...options });
}

export const webhookUrl = () => `${localEnv('SUPABASE_URL')}/functions/v1/stripe-webhook`;

/** What Stripe would post, from an address of its own so that no refusal counts against it. */
export function delivery(
  event: StripeEvent,
  options: { badSignature?: boolean; stale?: boolean } = {},
) {
  const { body, headers } = buildRequest({
    event,
    secret: localEnv('STRIPE_WEBHOOK_SECRET'),
    ...options,
  });
  return { data: body, headers: { ...headers, 'cf-connecting-ip': newAddress() } };
}

export const deliver = (request: APIRequestContext, event: StripeEvent) =>
  request.post(webhookUrl(), delivery(event));

export async function expectOutcome(
  request: APIRequestContext,
  event: StripeEvent,
  outcome: 'applied' | 'duplicate' | 'mismatch' | 'out_of_order',
): Promise<void> {
  await expectAnswer(await deliver(request, event), 200, { received: true, outcome });
}
