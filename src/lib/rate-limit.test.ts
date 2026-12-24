import { describe, expect, it } from 'vitest';
import { createRateLimiter } from './rate-limit';

function setup() {
  const clock = { now: 1_000_000 };
  const limiter = createRateLimiter({ limit: 5, windowMs: 300_000, now: () => clock.now });
  const hit = (key: string, times: number) =>
    Array.from({ length: times }, () => limiter.check(key).allowed);
  return { clock, limiter, hit };
}

describe('createRateLimiter', () => {
  it('allows 5 and blocks the 6th', () => {
    const { limiter, hit } = setup();

    expect(hit('a', 5)).toEqual([true, true, true, true, true]);
    expect(limiter.check('a')).toEqual({ allowed: false, retryAfterSeconds: 300 });
  });

  it('frees a key after the window', () => {
    const { clock, limiter, hit } = setup();
    hit('a', 5);

    clock.now += 299_999;
    expect(limiter.check('a')).toEqual({ allowed: false, retryAfterSeconds: 1 });

    clock.now += 1;
    expect(limiter.check('a')).toEqual({ allowed: true, retryAfterSeconds: 0 });
  });

  it('slides: each attempt expires on its own', () => {
    const { clock, limiter, hit } = setup();
    hit('a', 1);
    clock.now += 100_000;
    hit('a', 4);

    clock.now += 200_000;
    expect(limiter.check('a').allowed).toBe(true);
    expect(limiter.check('a')).toEqual({ allowed: false, retryAfterSeconds: 100 });
  });

  it('keeps keys independent', () => {
    const { limiter, hit } = setup();
    hit('a', 5);

    expect(limiter.check('b').allowed).toBe(true);
    expect(limiter.check('a').allowed).toBe(false);
  });

  it('gives back one attempt on refund, not the whole key', () => {
    const { limiter, hit } = setup();
    hit('a', 5);

    limiter.refund('a');

    expect(limiter.check('a').allowed).toBe(true);
    expect(limiter.check('a').allowed).toBe(false);
  });

  it('drops expired keys', () => {
    const { clock, limiter } = setup();
    limiter.check('a');
    limiter.check('b');

    clock.now += 300_000;
    limiter.check('c');

    expect(limiter.size()).toBe(1);
  });

  it('keeps at most maxKeys, dropping the least recently used first', () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 1000, maxKeys: 2 });
    limiter.check('a');
    limiter.check('b');
    limiter.check('a');
    limiter.check('c');

    expect(limiter.size()).toBe(2);
    expect(limiter.check('a').allowed).toBe(false);
    expect(limiter.check('b').allowed).toBe(true);
  });

  it('ignores a refund for an unknown key', () => {
    const { limiter, hit } = setup();

    limiter.refund('a');

    expect(hit('a', 6)).toEqual([true, true, true, true, true, false]);
  });
});
