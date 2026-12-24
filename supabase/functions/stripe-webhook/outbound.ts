/**
 * Sends the waiting outbound events to the automation project, signed as the contracts of
 * `contracts/` are. At least once: a receiver deduplicates on the id of the event.
 */
import { sign } from '../_shared/signature.ts';

const BATCH = 5;
// The batch is sent one by one and has to end within the 60 seconds a claim is leased for.
const TIMEOUT_MS = 5_000;
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

type OutboundEvent = { id: string; type: string; payload: unknown };

export type DeliveryLog = {
  level: 'info' | 'warn';
  outcome: string;
  delivered?: number;
  failed?: number;
  /** Results that could not be written down: those events are sent again. */
  unrecorded?: number;
  code?: string;
};

export type DeliveryDeps = {
  url: string | undefined;
  secret: string | undefined;
  claim: (limit: number) => Promise<{
    data: OutboundEvent[] | null;
    error: { code?: string } | null;
  }>;
  finish: (args: {
    p_id: string;
    p_delivered: boolean;
    p_error?: string;
  }) => Promise<{ error: { code?: string } | null }>;
  fetch: typeof fetch;
  log: (entry: DeliveryLog) => void;
  now: () => number;
  newId: () => string;
  timeoutMs?: number;
};

/** https, or http to this machine; no credentials in the address. */
function allowedUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { protocol, hostname, username, password } = new URL(value);
  if (username || password) return false;
  return protocol === 'https:' || (protocol === 'http:' && LOCAL_HOSTS.includes(hostname));
}

/** Null when the receiver took it, else its status or the kind of the error, never its answer. */
async function post(
  deps: DeliveryDeps,
  url: string,
  secret: string,
  event: OutboundEvent,
): Promise<string | null> {
  try {
    const body = new TextEncoder().encode(JSON.stringify(event.payload));
    const timestamp = String(Math.floor(deps.now() / 1000));
    const response = await deps.fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Fixwell-Event': event.type,
        'X-Fixwell-Delivery': deps.newId(),
        'X-Fixwell-Timestamp': timestamp,
        'X-Fixwell-Signature': await sign(secret, timestamp, body),
      },
      body,
      // A redirect would carry the signed event somewhere else.
      redirect: 'manual',
      signal: AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS),
    });
    await response.body?.cancel();
    return response.ok ? null : `HTTP ${response.status}`;
  } catch (error) {
    return error instanceof Error || error instanceof DOMException ? error.name : 'unknown error';
  }
}

/** The returned function never rejects. Without a receiver it claims nothing. */
export function createDelivery(deps: DeliveryDeps): () => Promise<void> {
  return async () => {
    const { url, secret, log } = deps;
    if (!url || !secret) return;
    if (!allowedUrl(url)) return log({ level: 'warn', outcome: 'receiver_url_refused' });

    const claimed = await deps
      .claim(BATCH)
      .catch(() => ({ data: null, error: { code: 'unreachable' } }));
    if (claimed.error) {
      return log({ level: 'warn', outcome: 'claim_failed', code: claimed.error.code });
    }

    let delivered = 0;
    let failed = 0;
    let unrecorded = 0;
    for (const event of claimed.data ?? []) {
      const problem = await post(deps, url, secret, event);
      if (problem === null) delivered += 1;
      else failed += 1;
      const recorded = await deps
        .finish({
          p_id: event.id,
          p_delivered: problem === null,
          ...(problem === null ? {} : { p_error: problem }),
        })
        .catch(() => ({ error: {} }));
      if (recorded.error) unrecorded += 1;
    }
    if (delivered + failed === 0) return;
    log({
      level: failed + unrecorded > 0 ? 'warn' : 'info',
      outcome: 'outbound',
      delivered,
      failed,
      ...(unrecorded > 0 ? { unrecorded } : {}),
    });
  };
}
