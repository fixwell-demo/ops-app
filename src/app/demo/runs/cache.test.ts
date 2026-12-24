import { describe, expect, it, vi } from 'vitest';
import { createReadCache } from './cache';

function setup(maxKeys = 50) {
  let time = 1_000;
  const cache = createReadCache<string>({ ttlMs: 30_000, maxKeys, now: () => time });
  return { cache, later: (ms: number) => (time += ms) };
}

const loading = (value: string | null = 'value') => vi.fn(async () => value);

describe('createReadCache', () => {
  it('reads once, then answers from memory for the time it keeps a value', async () => {
    const { cache, later } = setup();
    const load = loading();

    expect(await cache.get('a', load)).toBe('value');
    later(29_999);
    expect(await cache.get('a', load)).toBe('value');
    expect(load).toHaveBeenCalledTimes(1);

    later(1);
    await cache.get('a', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('counts the time from the end of a read', async () => {
    const { cache, later } = setup();
    const load = vi.fn(async () => {
      later(10_000);
      return 'slow';
    });

    await cache.get('a', load);
    later(29_999);
    await cache.get('a', load);

    expect(load).toHaveBeenCalledTimes(1);
  });

  it('shares one read between callers that ask at the same time', async () => {
    const { cache, later } = setup();
    let answer: (value: string) => void = () => {};
    const load = vi.fn(() => new Promise<string>((resolve) => (answer = resolve)));

    const first = cache.get('a', load);
    // However long the read takes.
    later(60_000);
    const second = cache.get('a', load);
    answer('shared');

    expect(await Promise.all([first, second])).toEqual(['shared', 'shared']);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('keeps each key apart', async () => {
    const { cache } = setup();

    expect(await cache.get('a', loading('A'))).toBe('A');
    expect(await cache.get('b', loading('B'))).toBe('B');
    expect(await cache.get('a', loading('other'))).toBe('A');
  });

  it('does not keep a read that gave nothing', async () => {
    const { cache } = setup();
    const load = loading(null);

    expect(await cache.get('a', load)).toBeNull();
    expect(await cache.get('a', load)).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('does not keep a read that threw', async () => {
    const { cache } = setup();

    await expect(cache.get('a', () => Promise.reject(new Error('down')))).rejects.toThrow('down');
    expect(await cache.get('a', loading())).toBe('value');
  });

  it('holds no more than its number of keys, and drops the oldest', async () => {
    const { cache } = setup(50);
    for (let i = 0; i <= 50; i++) await cache.get(`k${i}`, loading());

    const kept = loading();
    await cache.get('k1', kept);
    await cache.get('k50', kept);
    expect(kept).not.toHaveBeenCalled();

    const dropped = loading();
    await cache.get('k0', dropped);
    expect(dropped).toHaveBeenCalledTimes(1);
  });

  it('takes a key read again for a new one', async () => {
    const { cache, later } = setup(2);
    await cache.get('a', loading());
    later(10_000);
    await cache.get('b', loading());
    later(20_000);
    await cache.get('a', loading());
    await cache.get('c', loading());

    const again = loading();
    await cache.get('a', again);
    expect(again).not.toHaveBeenCalled();
  });
});
