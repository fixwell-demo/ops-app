import { afterEach, describe, expect, it, vi } from 'vitest';
import { clientAddress } from './client-address';

const from = (value: string, header = 'x-forwarded-for') =>
  clientAddress(new Headers({ [header]: value }));

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('clientAddress', () => {
  it('shares one key when the header is missing', () => {
    expect(clientAddress(new Headers())).toBe('unknown');
  });

  it('takes a single IPv4 entry', () => {
    expect(from('203.0.113.7')).toBe('203.0.113.7');
  });

  it('takes the last of several entries, whatever the client put first', () => {
    expect(from('198.51.100.1, 10.0.0.1, 203.0.113.7')).toBe('203.0.113.7');
    expect(from('spoofed,203.0.113.7')).toBe('203.0.113.7');
  });

  it.each([
    'garbage',
    '999.1.1.1',
    '203.0.113.7:443',
    '',
    '203.0.113.7, nonsense',
    'a'.repeat(500),
  ])('shares the unknown key for %j', (value) => {
    expect(from(value)).toBe('unknown');
  });

  it('keys IPv6 addresses by their /64', () => {
    const first = from('2001:db8:1:2:aaaa:bbbb:cccc:dddd');

    expect(first).toBe(from('2001:0DB8:0001:0002::1'));
    expect(first).not.toBe(from('2001:db8:1:3::1'));
    expect(from('::1')).toBe(from('::2'));
    expect(from('fe80::1%eth0')).toBe(from('fe80::2'));
  });

  it('keys an IPv4 address written as IPv6 by the IPv4 address', () => {
    expect(from('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(from('::ffff:203.0.113.8')).toBe('203.0.113.8');
  });

  it('reads the header named by CLIENT_IP_HEADER, and only that one', () => {
    vi.stubEnv('CLIENT_IP_HEADER', 'cf-connecting-ip');

    expect(from('203.0.113.7', 'cf-connecting-ip')).toBe('203.0.113.7');
    expect(from('203.0.113.7')).toBe('unknown');
  });

  it('falls back to x-forwarded-for when CLIENT_IP_HEADER is empty', () => {
    vi.stubEnv('CLIENT_IP_HEADER', '');

    expect(from('203.0.113.7')).toBe('203.0.113.7');
  });
});
