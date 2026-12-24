// The timing and state rules of the live board, kept out of React so they can be tested.
import type { REALTIME_SUBSCRIBE_STATES } from '@supabase/supabase-js';

type Timer = ReturnType<typeof setTimeout>;
export type Timers = {
  set: (run: () => void, ms: number) => Timer;
  clear: (timer: Timer) => void;
};

// Wrapped: the browser's setTimeout refuses to be called as a method of another object.
const browserTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (timer) => clearTimeout(timer),
};

/** At most one refresh per delay, at the end of it, however many changes arrive. */
export function createRefreshScheduler(
  refresh: () => void,
  timers: Timers = browserTimers,
  delayMs = 500,
) {
  let pending: Timer | null = null;
  let disposed = false;

  return {
    schedule() {
      if (disposed || pending !== null) return;
      pending = timers.set(() => {
        pending = null;
        refresh();
      }, delayMs);
    },
    dispose() {
      disposed = true;
      if (pending !== null) timers.clear(pending);
      pending = null;
    },
  };
}

/** Which jobs changed a moment ago. */
export function createHighlights(
  onChange: (ids: ReadonlySet<string>) => void,
  timers: Timers = browserTimers,
  durationMs = 2000,
) {
  const running = new Map<string, Timer>();
  let disposed = false;
  const report = () => onChange(new Set(running.keys()));

  return {
    mark(id: string) {
      if (disposed) return;
      const previous = running.get(id);
      if (previous !== undefined) timers.clear(previous);
      running.set(
        id,
        timers.set(() => {
          running.delete(id);
          report();
        }, durationMs),
      );
      report();
    },
    dispose() {
      disposed = true;
      running.forEach((timer) => timers.clear(timer));
      running.clear();
    },
  };
}

export type LiveState = 'connecting' | 'live' | 'reconnecting' | 'unavailable';

/**
 * For the callback of `channel.subscribe()`. After an error or a timeout the library joins
 * again by itself and reports SUBSCRIBED again; after CLOSED it does not.
 */
export function createStatusHandler({
  onState,
  onLive,
}: {
  onState: (state: LiveState) => void;
  /**
   * On every subscription, the first one too: what changed while the channel was not joined
   * sent nothing here, so the data has to be read again.
   */
  onLive: () => void;
}) {
  let subscribedBefore = false;

  return (status: `${REALTIME_SUBSCRIBE_STATES}`) => {
    switch (status) {
      case 'SUBSCRIBED':
        onLive();
        subscribedBefore = true;
        onState('live');
        break;
      case 'CHANNEL_ERROR':
      case 'TIMED_OUT':
        onState(subscribedBefore ? 'reconnecting' : 'unavailable');
        break;
      case 'CLOSED':
        onState('unavailable');
        break;
    }
  };
}
