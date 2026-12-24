import { describe, expect, it } from 'vitest';
import { callerAddress, createRefusedLimiter } from './refused-limiter.ts';

function clock() {
  let at = 1_000_000;
  return { now: () => at, advance: (ms: number) => (at += ms) };
}

describe('createRefusedLimiter', () => {
  it('blocks a caller after ten refused requests, and only that caller', () => {
    const limiter = createRefusedLimiter({ now: clock().now });
    for (let i = 0; i < 9; i++) limiter.record('a');
    expect(limiter.isBlocked('a')).toBe(false);

    limiter.record('a');

    expect(limiter.isBlocked('a')).toBe(true);
    expect(limiter.isBlocked('b')).toBe(false);
  });

  it('does not count a check', () => {
    const limiter = createRefusedLimiter({ limit: 1, now: clock().now });
    for (let i = 0; i < 20; i++) expect(limiter.isBlocked('a')).toBe(false);
    expect(limiter.size()).toBe(0);
  });

  it('forgets after the window', () => {
    const time = clock();
    const limiter = createRefusedLimiter({ now: time.now });
    for (let i = 0; i < 10; i++) limiter.record('a');

    time.advance(59_999);
    expect(limiter.isBlocked('a')).toBe(true);

    time.advance(1);
    expect(limiter.isBlocked('a')).toBe(false);
  });

  it('keeps a bounded number of callers and of entries', () => {
    const limiter = createRefusedLimiter({ maxKeys: 3, now: clock().now });
    for (let i = 0; i < 100; i++) limiter.record(`caller-${i}`);

    expect(limiter.size()).toBe(3);
  });

  it('drops expired callers', () => {
    const time = clock();
    const limiter = createRefusedLimiter({ now: time.now });
    limiter.record('a');
    time.advance(60_000);

    limiter.record('b');

    expect(limiter.size()).toBe(1);
  });
});

describe('callerAddress', () => {
  const from = (value: string, header?: string) =>
    callerAddress(new Headers({ [header ?? 'x-forwarded-for']: value }), header);

  it('takes the last entry, the one the nearest proxy added', () => {
    expect(from('198.51.100.1, 203.0.113.7')).toBe('203.0.113.7');
  });

  it('reads the named header and only that one', () => {
    expect(from('203.0.113.7', 'cf-connecting-ip')).toBe('203.0.113.7');
    expect(
      callerAddress(new Headers({ 'x-forwarded-for': '203.0.113.7' }), 'cf-connecting-ip'),
    ).toBe('unknown');
  });

  it('keys IPv6 addresses by their /64', () => {
    expect(from('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe(from('2001:0DB8:0001:0002::1'));
    expect(from('2001:db8:1:2::1')).not.toBe(from('2001:db8:1:3::1'));
  });

  // One /64 for these would be one key for all of IPv4.
  it('keys an IPv4 address written as IPv6 by the IPv4 address', () => {
    expect(from('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(from('::ffff:203.0.113.8')).toBe('203.0.113.8');
    expect(from('::ffff:102:304')).toBe('1.2.3.4');
    expect(from('0:0:0:0:0:FFFF:0102:0304')).toBe('1.2.3.4');
  });

  it('ignores the zone of a link-local address', () => {
    expect(from('fe80::1%eth0')).toBe(from('fe80::2'));
  });

  it.each(['', 'garbage', ':::::', '203.0.113.7:443x', 'a'.repeat(500)])(
    'shares one key for %j',
    (value) => {
      expect(from(value)).toBe('unknown');
    },
  );

  it('shares one key without the header', () => {
    expect(callerAddress(new Headers())).toBe('unknown');
  });
});
