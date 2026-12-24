/** Delays that double from the first one up to the cap. */
export function createBackoff(firstMs: number, capMs: number) {
  let delay = firstMs;

  return {
    next(): number {
      const current = delay;
      delay = Math.min(delay * 2, capMs);
      return current;
    },
    reset() {
      delay = firstMs;
    },
  };
}
