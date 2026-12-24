// Reads kept in memory for a while, by key. Callers that ask while a key is being read share
// that read. Each instance of the app keeps its own.

type Entry<T> = { until: number; value: Promise<T | null> };

export function createReadCache<T>({
  ttlMs,
  maxKeys,
  now,
}: {
  ttlMs: number;
  maxKeys: number;
  now: () => number;
}) {
  // In the order the keys were last read, so the first one is the oldest.
  const entries = new Map<string, Entry<T>>();

  return {
    /** A read that gives null, or throws, is not kept. */
    get(key: string, load: () => Promise<T | null>): Promise<T | null> {
      const held = entries.get(key);
      if (held && now() < held.until) return held.value;

      const entry: Entry<T> = { until: Infinity, value: load() };
      entries.delete(key);
      entries.set(key, entry);
      if (entries.size > maxKeys) entries.delete(entries.keys().next().value ?? key);

      const settle = (value: T | null) => {
        if (value !== null) entry.until = now() + ttlMs;
        else if (entries.get(key) === entry) entries.delete(key);
      };
      void entry.value.then(settle, () => settle(null));
      return entry.value;
    },
  };
}
