// Every sign-in reaches the auth service from this server's address and draws on one budget
// there. This counts all attempts made through the app: the login page's, per visitor, and the
// public isolation check's, under one key for everybody.
import { createRateLimiter } from '@/lib/rate-limit';

export const signInAttempts = createRateLimiter({ limit: 20, windowMs: 5 * 60_000 });
