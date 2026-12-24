import { describe, expect, it } from 'vitest';
import { createBackoff } from './backoff';

describe('createBackoff', () => {
  it('doubles from the first delay up to the cap', () => {
    const backoff = createBackoff(2000, 30_000);

    const delays = Array.from({ length: 7 }, () => backoff.next());

    expect(delays).toEqual([2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000]);
  });

  it('starts over after a reset', () => {
    const backoff = createBackoff(2000, 30_000);
    backoff.next();
    backoff.next();

    backoff.reset();

    expect(backoff.next()).toBe(2000);
  });
});
