import { describe, expect, it } from 'vitest';
import { API_VERSION, createStripe } from './client';

const key = (kind: 'sk' | 'rk', mode: 'test' | 'live') => [kind, mode, 'notarealkey'].join('_');
const base = { currency: 'eur', appUrl: 'http://localhost:3100' };
const mock = { host: '127.0.0.1', port: 12111, protocol: 'http' as const };

describe('createStripe', () => {
  it('pins the API version of the installed SDK', () => {
    const stripe = createStripe({ ...base, secretKey: key('sk', 'test') });

    expect(stripe.getApiField('version')).toBe(API_VERSION);
    expect(stripe.getApiField('host')).toBe('api.stripe.com');
  });

  it('talks to the mock when one is configured', () => {
    const stripe = createStripe({ ...base, secretKey: 'anything', apiHost: mock });

    expect(stripe.getApiField('host')).toBe('127.0.0.1');
    expect(stripe.getApiField('port')).toBe(12111);
    expect(stripe.getApiField('protocol')).toBe('http');
  });

  it.each([
    { secretKey: key('rk', 'test') },
    { secretKey: key('sk', 'live') },
    { secretKey: key('rk', 'live'), apiHost: mock },
    { secretKey: '', apiHost: mock },
  ])('throws before any request for a key it must not use (%#)', (config) => {
    expect(() => createStripe({ ...base, ...config })).toThrow('test mode');
  });
});
