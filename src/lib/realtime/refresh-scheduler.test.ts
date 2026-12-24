import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHighlights, createRefreshScheduler } from './refresh-scheduler';

// Handed in rather than patched globally, so the module has no hidden clock.
const timers = {
  set: (run: () => void, ms: number) => setTimeout(run, ms),
  clear: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('createRefreshScheduler', () => {
  it('turns a burst of changes into one refresh, 500 ms after the first', () => {
    const refresh = vi.fn();
    const scheduler = createRefreshScheduler(refresh, timers);

    for (let change = 0; change < 20; change++) {
      scheduler.schedule();
      vi.advanceTimersByTime(5);
    }
    vi.advanceTimersByTime(399);
    expect(refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(refresh).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(5000);
    expect(refresh).toHaveBeenCalledTimes(1);
    scheduler.schedule();
    vi.advanceTimersByTime(500);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('drops a pending refresh when disposed, and schedules none after', () => {
    const refresh = vi.fn();
    const scheduler = createRefreshScheduler(refresh, timers);

    scheduler.schedule();
    scheduler.dispose();
    scheduler.schedule();
    vi.advanceTimersByTime(5000);

    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('createHighlights', () => {
  const setup = () => {
    const seen: string[][] = [];
    const highlights = createHighlights((ids) => seen.push([...ids]), timers);
    return { highlights, current: () => seen.at(-1) };
  };

  it('counts the 2 seconds from the landing of the refresh, not from the message', () => {
    const { highlights, current } = setup();

    highlights.mark('a');
    expect(current()).toEqual(['a']);
    vi.advanceTimersByTime(500);
    highlights.requested();
    vi.advanceTimersByTime(2500);
    expect(current()).toEqual(['a']);
    highlights.landed();
    vi.advanceTimersByTime(1999);
    expect(current()).toEqual(['a']);
    vi.advanceTimersByTime(1);
    expect(current()).toEqual([]);
  });

  it('drops the mark after 10 seconds when no refresh lands', () => {
    const { highlights, current } = setup();

    highlights.mark('a');
    highlights.requested();
    vi.advanceTimersByTime(9999);
    expect(current()).toEqual(['a']);
    vi.advanceTimersByTime(1);
    expect(current()).toEqual([]);
  });

  it('leaves a job waiting when the refresh that lands was asked for before its change', () => {
    const { highlights, current } = setup();

    highlights.mark('a');
    highlights.requested();
    highlights.mark('b');
    highlights.landed();
    vi.advanceTimersByTime(3000);
    expect(current()).toEqual(['b']);
    highlights.requested();
    highlights.landed();
    vi.advanceTimersByTime(2000);
    expect(current()).toEqual([]);
  });

  it('waits for the next refresh when a marked job changes again', () => {
    const { highlights, current } = setup();

    highlights.mark('a');
    highlights.requested();
    highlights.landed();
    vi.advanceTimersByTime(1500);
    highlights.mark('a');
    vi.advanceTimersByTime(1500);
    expect(current()).toEqual(['a']);
    highlights.requested();
    highlights.landed();
    vi.advanceTimersByTime(2000);
    expect(current()).toEqual([]);
  });

  it('does not restart the count on a later refresh of other data', () => {
    const { highlights, current } = setup();

    highlights.mark('a');
    highlights.requested();
    highlights.landed();
    vi.advanceTimersByTime(1500);
    highlights.requested();
    highlights.landed();
    vi.advanceTimersByTime(500);
    expect(current()).toEqual([]);
  });

  it('reports nothing once disposed', () => {
    const onChange = vi.fn();
    const highlights = createHighlights(onChange, timers);

    highlights.mark('a');
    highlights.dispose();
    highlights.mark('b');
    highlights.landed();
    vi.advanceTimersByTime(60_000);

    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
