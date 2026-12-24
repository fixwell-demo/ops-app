// The timing rules of the live board, kept out of React so they can be tested.
export type Timer = ReturnType<typeof setTimeout>;
export type Timers = {
  set: (run: () => void, ms: number) => Timer;
  clear: (timer: Timer) => void;
};

// Wrapped: the browser's setTimeout refuses to be called as a method of another object.
export const browserTimers: Timers = {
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

type Mark = {
  /** Whether the data showing the change is still to be asked for, on its way, or there. */
  stage: 'waiting' | 'requested' | 'landed';
  timer: Timer;
};

/**
 * Which jobs changed a moment ago. The card shows the change only once a refresh has
 * landed, so the time a job stays marked is counted from then.
 */
export function createHighlights(
  onChange: (ids: ReadonlySet<string>) => void,
  timers: Timers = browserTimers,
  { durationMs = 2000, maxWaitMs = 10_000 } = {},
) {
  const marks = new Map<string, Mark>();
  let disposed = false;
  const report = () => onChange(new Set(marks.keys()));

  const clearAfter = (id: string, ms: number) =>
    timers.set(() => {
      marks.delete(id);
      report();
    }, ms);

  return {
    mark(id: string) {
      if (disposed) return;
      const previous = marks.get(id);
      if (previous) timers.clear(previous.timer);
      // The upper bound, for a refresh that never lands.
      marks.set(id, { stage: 'waiting', timer: clearAfter(id, maxWaitMs) });
      report();
    },
    /** A refresh has been asked for: it will hold every change marked so far. */
    requested() {
      for (const mark of marks.values()) {
        if (mark.stage === 'waiting') mark.stage = 'requested';
      }
    },
    /** The refreshed data is on the screen. */
    landed() {
      for (const [id, mark] of marks) {
        if (mark.stage !== 'requested') continue;
        timers.clear(mark.timer);
        marks.set(id, { stage: 'landed', timer: clearAfter(id, durationMs) });
      }
    },
    dispose() {
      disposed = true;
      for (const mark of marks.values()) timers.clear(mark.timer);
      marks.clear();
    },
  };
}
