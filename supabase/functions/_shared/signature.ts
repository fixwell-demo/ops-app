/** The signed webhook format of `contracts/`: HMAC-SHA256 over "<timestamp>.<raw body>". */
const PREFIX = 'sha256=';
const SIGNATURE = /^sha256=[0-9a-f]{64}$/;
const DIGITS = /^\d+$/;
const HMAC = { name: 'HMAC', hash: 'SHA-256' };

export type Verification =
  { ok: true } | { ok: false; reason: 'missing' | 'malformed' | 'stale' | 'mismatch' };

const encoder = new TextEncoder();

function importKey(secret: string) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), HMAC, false, ['sign', 'verify']);
}

function signedBytes(timestamp: string, rawBody: Uint8Array) {
  const prefix = encoder.encode(`${timestamp}.`);
  const bytes = new Uint8Array(prefix.length + rawBody.length);
  bytes.set(prefix);
  bytes.set(rawBody, prefix.length);
  return bytes;
}

export async function sign(
  secret: string,
  timestamp: string,
  rawBody: Uint8Array,
): Promise<string> {
  const key = await importKey(secret);
  const digest = await crypto.subtle.sign('HMAC', key, signedBytes(timestamp, rawBody));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0'));
  return PREFIX + hex.join('');
}

export async function verifySignature(opts: {
  secret: string;
  timestamp: string | null;
  signature: string | null;
  rawBody: Uint8Array;
  nowSeconds: number;
  toleranceSeconds?: number;
}): Promise<Verification> {
  const { secret, timestamp, signature, rawBody, nowSeconds, toleranceSeconds = 300 } = opts;
  if (timestamp === null || signature === null) return { ok: false, reason: 'missing' };
  if (!DIGITS.test(timestamp) || !SIGNATURE.test(signature)) {
    return { ok: false, reason: 'malformed' };
  }
  if (Math.abs(nowSeconds - Number(timestamp)) > toleranceSeconds) {
    return { ok: false, reason: 'stale' };
  }
  const claimed = new Uint8Array(32);
  for (let i = 0; i < claimed.length; i++) {
    const at = PREFIX.length + i * 2;
    claimed[i] = parseInt(signature.slice(at, at + 2), 16);
  }
  // `verify` compares the digests in constant time.
  const key = await importKey(secret);
  const matches = await crypto.subtle.verify('HMAC', key, claimed, signedBytes(timestamp, rawBody));
  return matches ? { ok: true } : { ok: false, reason: 'mismatch' };
}
