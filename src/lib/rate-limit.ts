/**
 * Sliding window, in memory, so one count per server process. `check` records the attempt
 * as it allows it: parallel requests cannot all pass before the first one is counted.
 * `refund` takes back the latest one, for attempts that turn out not to count.
 */
export function createRateLimiter(opts: { limit: number; windowMs: number; now?: () => number }) {
  const { limit, windowMs, now = Date.now } = opts;
  const attempts = new Map<string, number[]>();
  let lastSweep = now();

  const recent = (key: string, at: number) =>
    (attempts.get(key) ?? []).filter((time) => time > at - windowMs);

  // Callers choose the keys, so keys that have expired are dropped once per window.
  function sweep(at: number) {
    if (at - lastSweep < windowMs) return;
    lastSweep = at;
    for (const key of attempts.keys()) {
      if (recent(key, at).length === 0) attempts.delete(key);
    }
  }

  return {
    check(key: string): { allowed: boolean; retryAfterSeconds: number } {
      const at = now();
      sweep(at);
      const times = recent(key, at);
      const allowed = times.length < limit;
      if (allowed) times.push(at);
      attempts.set(key, times);
      const retryAfterSeconds = allowed ? 0 : Math.ceil((times[0] + windowMs - at) / 1000);
      return { allowed, retryAfterSeconds };
    },
    refund(key: string): void {
      attempts.get(key)?.pop();
    },
  };
}
