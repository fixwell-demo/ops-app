/** A sender of the inbound webhook, and a reader of what it left, for the tests. */
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { expect, type APIRequestContext, type APIResponse } from '@playwright/test';
import { DEMO_PASSWORD } from '../src/lib/auth/demo-logins';
import { sign } from '../supabase/functions/_shared/signature';
import { uniqueMarker, type Account } from './helpers';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A value of .env.local, which `npm run env:local` writes. */
export function localEnv(name: string): string {
  const value = parseEnv(readFileSync('.env.local', 'utf8'))[name];
  if (!value) throw new Error(`${name} is not in .env.local. Run: npm run env:local`);
  return value;
}

export const webhookUrl = () =>
  `${localEnv('NEXT_PUBLIC_SUPABASE_URL')}/functions/v1/inbound-inquiry`;

/** An address no other test or run has, so that nobody else's refusals count against it. */
export function newAddress(): string {
  const [a, b, c] = randomBytes(6).toString('hex').match(/.{4}/g)!;
  return `fd00:${a}:${b}:${c}::1`;
}

/** An event no other test or run has sent: its own id, customer name and email. */
export function inquiryEvent(marker: string, data: Record<string, unknown> = {}) {
  const tag = marker.split(' ').at(-1)!;
  return {
    id: randomUUID() as string,
    type: 'inquiry.created',
    version: 1,
    occurred_at: new Date().toISOString(),
    source: 'website',
    data: {
      inquiry_id: 1,
      name: `${marker} Quill`,
      email: `quill.${tag}@example.com`,
      phone: '555-0142',
      service: 'plumbing',
      message: `Message of ${marker}`,
      consent: true,
      ...data,
    } as Record<string, unknown>,
  };
}

export const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));

export const nowSeconds = () => Math.floor(Date.now() / 1000);

export type Delivery = { headers: Record<string, string>; body: Buffer };

/** What a sender posts: the body as it is, signed over exactly those bytes. */
export async function signedDelivery(
  body: Buffer,
  {
    timestamp = nowSeconds(),
    secret = localEnv('INBOUND_HMAC_SECRET'),
    address = newAddress(),
  } = {},
): Promise<Delivery> {
  return {
    body,
    headers: {
      'Content-Type': 'application/json',
      'X-Fixwell-Event': 'inquiry.created',
      'X-Fixwell-Delivery': randomUUID(),
      'X-Fixwell-Timestamp': String(timestamp),
      'X-Fixwell-Signature': await sign(secret, String(timestamp), body),
      // The function reads the caller's address from here: see scripts/write-env-local.mjs.
      'cf-connecting-ip': address,
    },
  };
}

export const post = (request: APIRequestContext, { headers, body }: Delivery, method = 'POST') =>
  request.fetch(webhookUrl(), { method, headers, data: body });

export const send = async (request: APIRequestContext, event: unknown) =>
  post(request, await signedDelivery(bytes(event)));

/** Status, both headers and the exact body, so that nothing of the request can be in it. */
export async function expectAnswer(
  response: APIResponse,
  status: number,
  body: Record<string, unknown>,
): Promise<void> {
  expect(await response.text()).toBe(JSON.stringify(body));
  expect(response.status()).toBe(status);
  expect(response.headers()['content-type']).toBe('application/json');
  expect(response.headers()['cache-control']).toBe('no-store');
}

/** Expects a 202 and returns the id of the new inquiry. */
export async function expectAccepted(response: APIResponse): Promise<string> {
  const { inquiry_id: id } = (await response.json()) as { inquiry_id: string };
  expect(id).toMatch(UUID);
  await expectAnswer(response, 202, { status: 'accepted', inquiry_id: id });
  return id;
}

const tokens = new Map<Account, string>();

/** The headers of a signed-in demo user: the publishable key and their own token. */
async function sessionOf(request: APIRequestContext, account: Account) {
  const apikey = localEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY');
  let token = tokens.get(account);
  if (!token) {
    const response = await request.post(
      `${localEnv('NEXT_PUBLIC_SUPABASE_URL')}/auth/v1/token?grant_type=password`,
      {
        headers: { apikey },
        data: { email: `${account}@example.com`, password: DEMO_PASSWORD },
      },
    );
    expect(response.status(), `signing in as ${account}`).toBe(200);
    token = ((await response.json()) as { access_token: string }).access_token;
    tokens.set(account, token);
  }
  return { apikey, Authorization: `Bearer ${token}` };
}

/** Rows of a table as `account` sees them, which is what row-level security lets through. */
export async function rows(
  request: APIRequestContext,
  account: Account,
  table: 'inquiries' | 'inbound_events' | 'reply_drafts' | 'outbox',
  filter: Record<string, string>,
): Promise<Record<string, unknown>[]> {
  const response = await request.get(`${localEnv('NEXT_PUBLIC_SUPABASE_URL')}/rest/v1/${table}`, {
    headers: await sessionOf(request, account),
    params: { select: '*', ...filter },
  });
  expect(response.status(), `reading ${table} as ${account}`).toBe(200);
  return response.json();
}

/** Changes one inquiry through the REST API, for what no screen offers. */
export async function updateInquiry(
  request: APIRequestContext,
  account: Account,
  id: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const response = await request.patch(
    `${localEnv('NEXT_PUBLIC_SUPABASE_URL')}/rest/v1/inquiries`,
    {
      headers: { ...(await sessionOf(request, account)), Prefer: 'return=representation' },
      params: { id: `eq.${id}` },
      data: patch,
    },
  );
  expect(response.status(), `changing an inquiry as ${account}`).toBe(200);
  expect(await response.json(), 'the changed rows').toHaveLength(1);
}

export const inquiriesOf = (request: APIRequestContext, marker: string) =>
  rows(request, 'fixwell.manager', 'inquiries', { customer_name: `like.*${marker}*` });

/**
 * A delete that row-level security refuses still answers with success, so what is left is read
 * back. `kept`: the inquiry has a decided draft and is expected to stay.
 */
async function deleteInquiries(
  request: APIRequestContext,
  filter: Record<string, string>,
  { kept = false } = {},
) {
  const response = await request.delete(
    `${localEnv('NEXT_PUBLIC_SUPABASE_URL')}/rest/v1/inquiries`,
    { headers: await sessionOf(request, 'fixwell.manager'), params: filter },
  );
  expect(response.ok(), 'deleting the inquiries of a test').toBe(true);
  if (kept) return;
  const left = await rows(request, 'fixwell.manager', 'inquiries', filter);
  expect(left, 'inquiries of a test left behind').toEqual([]);
}

export const removeInquiry = (
  request: APIRequestContext,
  id: string,
  options?: { kept: boolean },
) => deleteInquiries(request, { id: `eq.${id}` }, options);

/** Deletes the inquiries of a test that may be; those with a decided reply stay as records. */
export const removeUndecidedInquiries = (request: APIRequestContext, marker: string) =>
  deleteInquiries(request, { customer_name: `like.*${marker}*` }, { kept: true });

/**
 * A marker for the customer names of one test. The inquiries carrying it are deleted afterwards,
 * so that repeated runs do not fill the lists.
 */
export const markerFixture = async (
  { request }: { request: APIRequestContext },
  provide: (marker: string) => Promise<void>,
) => {
  const marker = uniqueMarker();
  await provide(marker);
  await deleteInquiries(request, { customer_name: `like.*${marker}*` });
};
