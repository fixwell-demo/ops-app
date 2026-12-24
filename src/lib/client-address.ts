import { isIP } from 'node:net';

/** Everybody whose address cannot be read, so that they share one small allowance. */
const UNKNOWN = 'unknown';

const IPV4_MAPPED = '0:0:0:0:0:ffff';

/** The eight groups of a valid IPv6 address, without leading zeros. */
function groups(address: string): string[] {
  // The URL parser writes every form of an address, dotted tails included, the same way.
  const [head, tail] = new URL(`http://[${address}]`).hostname.slice(1, -1).split('::');
  const start = head ? head.split(':') : [];
  if (tail === undefined) return start;
  const end = tail ? tail.split(':') : [];
  return [...start, ...Array<string>(8 - start.length - end.length).fill('0'), ...end];
}

/** One visitor usually has a whole /64, so IPv6 addresses count by that prefix. */
function ipv6Key(address: string): string {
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
}

/**
 * The caller's address as a rate limiter key. Only the last entry of the header counts: it is
 * the one the nearest proxy added, and everything before it is what the client claimed.
 * CLIENT_IP_HEADER names the header the edge sets.
 */
export function clientAddress(headers: Headers): string {
  const value = headers.get(process.env.CLIENT_IP_HEADER || 'x-forwarded-for');
  const last = value?.split(',').at(-1)?.trim() ?? '';
  switch (isIP(last)) {
    case 4:
      return last;
    case 6:
      return ipv6Key(last);
    default:
      return UNKNOWN;
  }
}
