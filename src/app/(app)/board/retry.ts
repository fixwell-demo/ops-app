import { createBackoff } from '@/lib/realtime/backoff';

/**
 * The delays between the automatic retries of a board that failed to load. Kept outside the
 * error component, which is mounted anew after every retry that fails.
 */
export const boardRetry = createBackoff(2000, 30_000);
