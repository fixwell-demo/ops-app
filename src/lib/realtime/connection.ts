// Keeps a channel joined: what to do about each status, and when to try again.
import type { REALTIME_SUBSCRIBE_STATES } from '@supabase/supabase-js';
import { createBackoff } from './backoff';
import { browserTimers, type Timer, type Timers } from './refresh-scheduler';

export type LiveState = 'connecting' | 'live' | 'reconnecting' | 'unavailable';
export type ChannelStatus = `${REALTIME_SUBSCRIBE_STATES}`;

const FIRST_DELAY_MS = 1000;
const MAX_DELAY_MS = 30_000;
/** After this many in a row, a refused join for example, the board says so and slows down. */
const FAILURES_UNTIL_UNAVAILABLE = 5;

/**
 * Every status other than SUBSCRIBED gives the channel up and joins a new one later. That
 * replaces the library's own rejoin, which stops after CLOSED and, for a refused join,
 * repeats for ever.
 */
export function createLiveConnection({
  open,
  onState,
  onLive,
  timers = browserTimers,
}: {
  /** Joins a new channel, and resolves to what removes it. */
  open: (report: (status: ChannelStatus) => void) => Promise<() => void>;
  onState: (state: LiveState) => void;
  /**
   * On every subscription, the first one too: what changed while the channel was not joined
   * sent nothing here, so the data has to be read again.
   */
  onLive: () => void;
  timers?: Timers;
}) {
  const backoff = createBackoff(FIRST_DELAY_MS, MAX_DELAY_MS);
  let failures = 0;
  // Tells the current channel from the ones given up, whose late reports mean nothing.
  let current = 0;
  let close: (() => void) | null = null;
  let pending: Timer | null = null;
  let disposed = false;

  function drop() {
    current++;
    close?.();
    close = null;
  }

  function retry() {
    drop();
    failures++;
    const givenUp = failures >= FAILURES_UNTIL_UNAVAILABLE;
    onState(givenUp ? 'unavailable' : 'reconnecting');
    const delay = backoff.next();
    pending = timers.set(
      () => {
        pending = null;
        connect();
      },
      givenUp ? MAX_DELAY_MS : delay,
    );
  }

  function connect() {
    const mine = ++current;
    const stale = () => disposed || mine !== current;

    open((status) => {
      if (stale()) return;
      if (status !== 'SUBSCRIBED') return retry();
      failures = 0;
      backoff.reset();
      onLive();
      onState('live');
    }).then(
      (remove) => {
        if (stale()) remove();
        else close = remove;
      },
      () => {
        if (!stale()) retry();
      },
    );
  }

  return {
    start: connect,
    dispose() {
      disposed = true;
      if (pending !== null) timers.clear(pending);
      pending = null;
      drop();
    },
  };
}
