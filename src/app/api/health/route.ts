export const dynamic = 'force-dynamic';

/** Liveness only: no upstream calls, never cached. */
export function GET(): Response {
  return Response.json({ status: 'ok' }, { headers: { 'Cache-Control': 'no-store' } });
}
