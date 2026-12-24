/** What a server action returns. Expected failures are values, never thrown to the client. */
export type ActionResult =
  { ok: true } | { ok: false; error: string; fieldErrors?: Record<string, string[]> };
