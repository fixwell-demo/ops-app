/**
 * Sliding window, in memory, so one count per server process. `check` records the attempt
 * as it allows it: parallel requests cannot all pass before the first one is counted.
 * `refund` takes back the latest one, for attempts that turn out not to count.
 */
export function createRateLimiter(opts: {
  limit: number;
  windowMs: number;
  maxKeys?: number;
  now?: () => number;
}) {
  const { limit, windowMs, maxKeys = 10_000, now = Date.now } = opts;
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
      // Re-inserted, so the map stays ordered from the least to the most recently used.
      attempts.delete(key);
      attempts.set(key, times);
      if (attempts.size > maxKeys) {
        const [oldest] = attempts.keys();
        attempts.delete(oldest);
      }
      const retryAfterSeconds = allowed ? 0 : Math.ceil((times[0] + windowMs - at) / 1000);
      return { allowed, retryAfterSeconds };
    },
    size: () => attempts.size,
    refund(key: string): void {
      attempts.get(key)?.pop();
    },
  };
}
