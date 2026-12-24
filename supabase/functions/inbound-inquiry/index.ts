// Runs in the Edge runtime (Deno). Wiring only: the logic is in the modules it imports.
import { createClient } from '@supabase/supabase-js';
import { createRefusedLimiter } from '../_shared/refused-limiter.ts';
import { readConfig } from './config.ts';
import { createHandler, type HandlerDeps } from './handler.ts';

const config = readConfig((name) => Deno.env.get(name));
// The only use of the service role: one RPC.
const supabase = config.ok
  ? createClient(config.supabaseUrl, config.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  : null;

const ingest: HandlerDeps['ingest'] = async (args) => {
  if (!supabase) throw new Error('not configured');
  return await supabase.rpc('ingest_inquiry_event', args);
};

Deno.serve(
  createHandler({
    config,
    ingest,
    limiter: createRefusedLimiter(),
    log: (entry) => console.log(JSON.stringify(entry)),
    now: Date.now,
  }),
);
