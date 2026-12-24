// Stripe's messages can quote what was sent, so a log gets the type and the code only.
export function stripeErrorCode(error: unknown): string {
  const { type, code } = (error ?? {}) as { type?: unknown; code?: unknown };
  return [type, code].filter((part) => typeof part === 'string').join(' ') || 'unknown error';
}
