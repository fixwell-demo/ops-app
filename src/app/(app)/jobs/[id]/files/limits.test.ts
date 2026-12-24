import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFileLimit, fileLimitScale } from './limits';

afterEach(() => vi.unstubAllEnvs());

describe('createFileLimit', () => {
  let time = 0;
  const limit = () => createFileLimit(2, () => time);

  it('refuses a user over the limit from any address, for a minute', () => {
    const allow = limit();
    time = 0;
    expect([allow('u', 'a'), allow('u', 'b'), allow('u', 'c')]).toEqual([true, true, false]);
    expect(allow('other', 'd')).toBe(true);
    time = 59_999;
    expect(allow('u', 'a')).toBe(false);
    time = 60_000;
    expect(allow('u', 'a')).toBe(true);
  });

  it('refuses an address over the limit for any user', () => {
    const allow = limit();
    time = 0;
    expect([allow('u', 'a'), allow('v', 'a'), allow('w', 'a')]).toEqual([true, true, false]);
  });
});

describe('fileLimitScale', () => {
  it.each([
    [undefined, 1],
    ['', 1],
    ['0', 1],
    ['-3', 1],
    ['2.5', 1],
    ['many', 1],
    ['1000', 1],
    ['50', 50],
  ])('reads %j as %i', (value, scale) => {
    vi.stubEnv('FILE_LIMIT_SCALE', value);

    expect(fileLimitScale()).toBe(scale);
  });
});
