/**
 * Slows down a caller that keeps being refused. In memory, so one count per runtime
 * instance, and best effort: it spares work, the signature is what keeps callers out.
 */
export function createRefusedLimiter(
  opts: { limit?: number; windowMs?: number; maxKeys?: number; now?: () => number } = {},
) {
  const { limit = 10, windowMs = 60_000, maxKeys = 10_000, now = Date.now } = opts;
  const refused = new Map<string, number[]>();

  const recent = (key: string) =>
    (refused.get(key) ?? []).filter((time) => time > now() - windowMs);

  return {
    isBlocked: (key: string): boolean => recent(key).length >= limit,
    record(key: string): void {
      const times = [...recent(key), now()].slice(-limit);
      // Re-inserted, so the map stays ordered from the least to the most recently refused:
      // expired callers are at the front.
      refused.delete(key);
      refused.set(key, times);
      for (const oldest of refused.keys()) {
        if (refused.size <= maxKeys && recent(oldest).length > 0) break;
        refused.delete(oldest);
      }
    },
    size: () => refused.size,
  };
}

export type RefusedLimiter = ReturnType<typeof createRefusedLimiter>;

/** Everybody whose address cannot be read. */
const UNKNOWN = 'unknown';

/** One visitor usually has a whole /64, so IPv6 addresses count by that prefix. */
function ipv6Key(address: string): string {
  try {
    // The URL parser writes every form of an address the same way.
    const [head, tail = ''] = new URL(`http://[${address}]`).hostname.slice(1, -1).split('::');
    const start = head ? head.split(':') : [];
    const end = tail ? tail.split(':') : [];
    const zeros = Array<string>(8 - start.length - end.length).fill('0');
    return `${[...start, ...zeros, ...end].slice(0, 4).join(':')}::/64`;
  } catch {
    return UNKNOWN;
  }
}

/**
 * Only the last entry counts: the nearest proxy added it, and what comes before is what the
 * client claimed.
 */
export function callerAddress(headers: Headers, header = 'x-forwarded-for'): string {
  const last = headers.get(header)?.split(',').at(-1)?.trim() ?? '';
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(last)) return last;
  return last.includes(':') && last.length <= 45 ? ipv6Key(last) : UNKNOWN;
}
