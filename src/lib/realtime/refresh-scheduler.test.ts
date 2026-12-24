import { REALTIME_SUBSCRIBE_STATES } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createHighlights,
  createRefreshScheduler,
  createStatusHandler,
  type LiveState,
} from './refresh-scheduler';

const { SUBSCRIBED, CHANNEL_ERROR, TIMED_OUT, CLOSED } = REALTIME_SUBSCRIBE_STATES;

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

  it('marks a job for 2 seconds', () => {
    const { highlights, current } = setup();

    highlights.mark('a');
    expect(current()).toEqual(['a']);
    vi.advanceTimersByTime(1999);
    expect(current()).toEqual(['a']);
    vi.advanceTimersByTime(1);
    expect(current()).toEqual([]);
  });

  it('times each job on its own and starts over when it changes again', () => {
    const { highlights, current } = setup();

    highlights.mark('a');
    vi.advanceTimersByTime(1000);
    highlights.mark('b');
    highlights.mark('a');
    vi.advanceTimersByTime(1500);
    expect(current()).toEqual(['a', 'b']);
    vi.advanceTimersByTime(500);
    expect(current()).toEqual([]);
  });

  it('reports nothing once disposed', () => {
    const onChange = vi.fn();
    const highlights = createHighlights(onChange, timers);

    highlights.mark('a');
    highlights.dispose();
    highlights.mark('b');
    vi.advanceTimersByTime(5000);

    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe('createStatusHandler', () => {
  const setup = () => {
    const states: LiveState[] = [];
    const onLive = vi.fn();
    const handle = createStatusHandler({
      onState: (state) => states.push(state),
      onLive,
    });
    return { handle, onLive, state: () => states.at(-1) };
  };

  it('refreshes once when first subscribed: a change may have come before the join', () => {
    const { handle, state, onLive } = setup();

    handle(SUBSCRIBED);

    expect(state()).toBe('live');
    expect(onLive).toHaveBeenCalledTimes(1);
  });

  it.each([CHANNEL_ERROR, TIMED_OUT])('%s before the first subscription: unavailable', (status) => {
    const { handle, state } = setup();

    handle(status);

    expect(state()).toBe('unavailable');
  });

  it.each([CHANNEL_ERROR, TIMED_OUT])(
    '%s after it: reconnecting, then one refresh on the way back',
    (status) => {
      const { handle, state, onLive } = setup();

      handle(SUBSCRIBED);
      handle(status);
      handle(status);
      expect(state()).toBe('reconnecting');
      expect(onLive).toHaveBeenCalledTimes(1);

      handle(SUBSCRIBED);
      expect(state()).toBe('live');
      expect(onLive).toHaveBeenCalledTimes(2);
    },
  );

  it('refreshes when the very first join only succeeds on a retry', () => {
    const { handle, state, onLive } = setup();

    handle(CHANNEL_ERROR);
    handle(SUBSCRIBED);

    expect(state()).toBe('live');
    expect(onLive).toHaveBeenCalledTimes(1);
  });

  it('is unavailable when the channel is closed, since nothing rejoins it', () => {
    const { handle, state } = setup();

    handle(SUBSCRIBED);
    handle(CLOSED);

    expect(state()).toBe('unavailable');
  });
});
