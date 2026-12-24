import { REALTIME_SUBSCRIBE_STATES } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLiveConnection, type ChannelStatus, type LiveState } from './connection';

const { SUBSCRIBED, CHANNEL_ERROR, TIMED_OUT, CLOSED } = REALTIME_SUBSCRIBE_STATES;

const timers = {
  set: (run: () => void, ms: number) => setTimeout(run, ms),
  clear: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Every attempt to open a channel, with what the test can do to it. */
function setup() {
  const attempts: { report: (status: ChannelStatus) => void; close: () => void }[] = [];
  const states: LiveState[] = [];
  const onLive = vi.fn();
  const open = vi.fn(async (report: (status: ChannelStatus) => void) => {
    const close = vi.fn();
    attempts.push({ report, close });
    return close;
  });
  const connection = createLiveConnection({
    open,
    onState: (state) => states.push(state),
    onLive,
    timers,
  });
  return {
    connection,
    open,
    attempts,
    onLive,
    state: () => states.at(-1),
    report: (status: ChannelStatus) => attempts.at(-1)!.report(status),
  };
}

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

describe('createLiveConnection', () => {
  it('is live once subscribed, and reads the data again: a change may have come first', async () => {
    const { connection, report, state, onLive } = setup();
    connection.start();
    await tick();

    report(SUBSCRIBED);

    expect(state()).toBe('live');
    expect(onLive).toHaveBeenCalledTimes(1);
  });

  it.each([CLOSED, CHANNEL_ERROR, TIMED_OUT])(
    'after %s it removes the channel, joins a new one and refreshes on it',
    async (status) => {
      const { connection, report, state, onLive, open, attempts } = setup();
      connection.start();
      await tick();
      report(SUBSCRIBED);

      report(status);
      expect(state()).toBe('reconnecting');
      expect(attempts[0].close).toHaveBeenCalledTimes(1);

      await tick(999);
      expect(open).toHaveBeenCalledTimes(1);
      await tick(1);
      expect(open).toHaveBeenCalledTimes(2);

      report(SUBSCRIBED);
      expect(state()).toBe('live');
      expect(onLive).toHaveBeenCalledTimes(2);
    },
  );

  it('ignores what a channel it has given up still reports', async () => {
    const { connection, state, open, attempts } = setup();
    connection.start();
    await tick();

    attempts[0].report(CHANNEL_ERROR);
    attempts[0].report(CLOSED);
    attempts[0].report(SUBSCRIBED);

    expect(state()).toBe('reconnecting');
    await tick(1000);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('waits 1, 2, 4 and 8 s, then gives up saying so and tries every 30 s', async () => {
    const { connection, report, state, open } = setup();
    connection.start();
    await tick();

    for (const delay of [1000, 2000, 4000, 8000]) {
      report(CHANNEL_ERROR);
      expect(state()).toBe('reconnecting');
      const before = open.mock.calls.length;
      await tick(delay - 1);
      expect(open).toHaveBeenCalledTimes(before);
      await tick(1);
      expect(open).toHaveBeenCalledTimes(before + 1);
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      report(CHANNEL_ERROR);
      expect(state()).toBe('unavailable');
      const before = open.mock.calls.length;
      await tick(29_999);
      expect(open).toHaveBeenCalledTimes(before);
      await tick(1);
      expect(open).toHaveBeenCalledTimes(before + 1);
    }
  });

  it('starts the delays over after a subscription', async () => {
    const { connection, report, state, open } = setup();
    connection.start();
    await tick();
    for (let attempt = 0; attempt < 6; attempt++) {
      report(CHANNEL_ERROR);
      await tick(30_000);
    }

    report(SUBSCRIBED);
    report(CLOSED);

    expect(state()).toBe('reconnecting');
    const before = open.mock.calls.length;
    await tick(1000);
    expect(open).toHaveBeenCalledTimes(before + 1);
  });

  it('tries again when opening the channel fails', async () => {
    const { connection, state, open } = setup();
    open.mockRejectedValueOnce(new Error('no token'));
    connection.start();
    await tick();

    expect(state()).toBe('reconnecting');
    await tick(1000);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('cancels a pending reconnect when disposed', async () => {
    const { connection, report, open } = setup();
    connection.start();
    await tick();

    report(CLOSED);
    connection.dispose();
    await tick(60_000);

    expect(open).toHaveBeenCalledTimes(1);
  });

  it('closes the open channel when disposed, and reports nothing more', async () => {
    const { connection, report, state, attempts, open } = setup();
    connection.start();
    await tick();
    report(SUBSCRIBED);

    connection.dispose();
    report(CLOSED);
    await tick(60_000);

    expect(attempts[0].close).toHaveBeenCalledTimes(1);
    expect(state()).toBe('live');
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('closes a channel that is opened only after disposal', async () => {
    const { connection, attempts } = setup();
    connection.start();
    connection.dispose();
    await tick();

    expect(attempts[0].close).toHaveBeenCalledTimes(1);
  });
});
