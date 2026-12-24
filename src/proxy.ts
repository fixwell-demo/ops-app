import { NextResponse, type NextRequest } from 'next/server';
import { supabaseConfig } from '@/lib/env';
import { buildCsp } from '@/lib/security/csp';
import { carryOver, updateSession } from '@/lib/supabase/proxy';

// A first check only. Pages and actions must not rely on the proxy: each one verifies the
// session and the role itself (src/app/access-rules.test.ts holds them to it).

const PROTECTED_PATHS = ['/approvals', '/board', '/inquiries', '/jobs'];

const isProtected = (pathname: string) =>
  PROTECTED_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`));

/**
 * A Server Action call: with JavaScript it names the action in a header, without it the form
 * is posted as multipart. Next tells them apart from page requests the same way.
 */
const isActionRequest = (request: NextRequest) =>
  request.method === 'POST' &&
  (request.headers.has('next-action') ||
    (request.headers.get('content-type')?.startsWith('multipart/form-data') ?? false));

async function checkSession(request: NextRequest, response: NextResponse) {
  try {
    // Awaited to the end, however long it is: a refresh that is walked away from can still
    // succeed, and then the new session is written to a response nobody sends. The requests
    // inside have their own time limit.
    const session = await updateSession(request, response);
    return { ...session, failed: session.unavailable ?? false };
  } catch (error) {
    // Fail closed: without a verified user, protected pages are not served.
    console.error('Session check failed:', error instanceof Error ? error.message : error);
    return { response, userId: null, failed: true };
  }
}

// Reloads itself, so a page comes back when the service does. It also stands in for a refresh
// of an open page: Next's router loads a response it cannot read as a document. No script and
// no style: the policy would refuse them.
const unavailablePage = (message: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<meta http-equiv="refresh" content="5">
<link rel="icon" href="data:,">
<title>Fixwell operations</title>
</head>
<body>
<p>Fictional company, demo data</p>
<main>
<p>${message}</p>
</main>
</body>
</html>
`;

const OUTAGE = 'The sign-in service is not responding. Try again in a moment.';
const NOT_CONNECTED = "The demo's database is not connected yet.";

// Not a redirect to /login: that page may then find a session and send the visitor straight back.
function unavailable(csp: string, message: string): NextResponse {
  return new NextResponse(unavailablePage(message), {
    status: 503,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Security-Policy': csp,
      'Content-Type': 'text/html; charset=utf-8',
      'Retry-After': '5',
    },
  });
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const config = supabaseConfig();
  const csp = buildCsp({
    nonce,
    isDev: process.env.NODE_ENV === 'development',
    supabaseUrl: config?.url,
  });

  // Next reads the nonce from the request header and puts it on its own scripts.
  request.headers.set('Content-Security-Policy', csp);

  const next = NextResponse.next({ request: { headers: request.headers } });
  next.headers.set('Content-Security-Policy', csp);

  const { pathname, search } = request.nextUrl;
  // Nobody's session matters to the public run log, and a shared cache may keep its answer.
  if (pathname === '/demo/runs') return next;
  // Without settings there is no session to check, and no action on these paths can work.
  if (!config) return isProtected(pathname) ? unavailable(csp, NOT_CONNECTED) : next;

  const { response, userId, failed } = await checkSession(request, next);
  if (userId !== null || !isProtected(pathname)) return response;
  // Actions check the caller themselves. Sign-out has to run without a session, to drop the
  // cookie, and a redirect would replay the POST at /login.
  if (isActionRequest(request)) return response;
  if (failed) return carryOver(response, unavailable(csp, OUTAGE));

  const login = new URL('/login', request.url);
  login.searchParams.set('next', `${pathname}${search}`);
  return carryOver(response, NextResponse.redirect(login, 307));
}

export const config = {
  // Everything that can return a document, including 404s and prefetches.
  matcher: ['/((?!_next/static|_next/image).*)'],
};
