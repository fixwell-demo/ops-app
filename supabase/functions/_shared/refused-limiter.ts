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

const IPV4_MAPPED = '0:0:0:0:0:ffff';

/** The eight groups of an IPv6 address, without leading zeros. Throws if it is none. */
function groups(address: string): string[] {
  // The URL parser writes every form of an address, dotted tails included, the same way.
  const [head, tail = ''] = new URL(`http://[${address}]`).hostname.slice(1, -1).split('::');
  const start = head ? head.split(':') : [];
  const end = tail ? tail.split(':') : [];
  const zeros = Array<string>(8 - start.length - end.length).fill('0');
  return [...start, ...zeros, ...end];
}

/**
 * One visitor usually has a whole /64, so IPv6 addresses count by that prefix. The same rules
 * as `src/lib/client-address.ts`, which needs Node.
 */
function ipv6Key(address: string): string {
  try {
    const parts = groups(address.split('%')[0]);
    // An IPv4 caller on a dual-stack socket: the /64 of these would be one key for all of IPv4.
    if (parts.slice(0, 6).join(':') === IPV4_MAPPED) {
      return parts
        .slice(6)
        .map((part) => parseInt(part, 16))
        .flatMap((value) => [value >> 8, value & 0xff])
        .join('.');
    }
    return `${parts.slice(0, 4).join(':')}::/64`;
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
