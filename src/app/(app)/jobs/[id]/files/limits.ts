// How often one caller may use the file actions. In memory, so per server process.
import { createRateLimiter } from '@/lib/rate-limit';

/**
 * A limit per minute for a user and for an address: either one over it refuses. The demo
 * logins are shared, and one visitor can use several of them.
 */
export function createFileLimit(limit: number, now = () => Date.now()) {
  const limiter = createRateLimiter({ limit, windowMs: 60_000, now });
  return (userId: string, address: string): boolean => {
    const user = limiter.check(`user:${userId}`).allowed;
    const client = limiter.check(`address:${address}`).allowed;
    return user && client;
  };
}

/**
 * Multiplies the limits, for the end-to-end run only: there many tests are one demo user
 * within a minute (playwright.config.ts). Unset, or anything but 1 to 100, means 1.
 */
export function fileLimitScale(): number {
  const scale = Number(process.env.FILE_LIMIT_SCALE);
  return Number.isInteger(scale) && scale >= 1 && scale <= 100 ? scale : 1;
}
