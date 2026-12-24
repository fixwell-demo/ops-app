// Runs in the Edge runtime (Deno). Wiring only: the logic is in the modules it imports.
import { createClient } from '@supabase/supabase-js';
import { createRefusedLimiter } from '../_shared/refused-limiter.ts';
import { readConfig } from './config.ts';
import { createHandler, type HandlerDeps } from './handler.ts';
import { createDelivery, type DeliveryDeps } from './outbound.ts';
import { verifyStripeSignature } from './verify.ts';

// Keeps the instance alive for work that goes on after the response.
declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void };

const config = readConfig((name) => Deno.env.get(name));
// The service role is used for three functions of the database and nothing else.
const supabase = config.ok
  ? createClient(config.supabaseUrl, config.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  : null;

function database() {
  if (!supabase) throw new Error('not configured');
  return supabase;
}

const applyEvent: HandlerDeps['applyEvent'] = async (args) =>
  await database().rpc('apply_stripe_event', args);
const claim: DeliveryDeps['claim'] = async (limit) =>
  await database().rpc('claim_outbound_events', { p_limit: limit });
const finish: DeliveryDeps['finish'] = async (args) =>
  await database().rpc('finish_outbound_event', args);

const log = (entry: { level: 'info' | 'warn' }) =>
  (entry.level === 'warn' ? console.warn : console.log)(JSON.stringify(entry));

const delivery = createDelivery({
  url: config.ok ? config.receiverUrl : undefined,
  secret: config.ok ? config.receiverSecret : undefined,
  claim,
  finish,
  fetch,
  log,
  now: Date.now,
  newId: () => crypto.randomUUID(),
});

Deno.serve(
  createHandler({
    config,
    verify: verifyStripeSignature,
    applyEvent,
    deliver: () => EdgeRuntime.waitUntil(delivery()),
    limiter: createRefusedLimiter(),
    log,
    now: Date.now,
  }),
);
