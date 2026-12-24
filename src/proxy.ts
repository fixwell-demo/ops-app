import { NextResponse, type NextRequest } from 'next/server';
import { publicEnv } from '@/lib/env';
import { buildCsp } from '@/lib/security/csp';
import { carryOver, updateSession } from '@/lib/supabase/proxy';

const PROTECTED_PATHS = ['/inquiries', '/jobs'];

const isProtected = (pathname: string) =>
  PROTECTED_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`));

/** Undefined when not configured, so that public pages still render. */
function supabaseUrl(): string | undefined {
  try {
    return publicEnv.NEXT_PUBLIC_SUPABASE_URL;
  } catch {
    return undefined;
  }
}

// An unreachable auth server makes the refresh retry for far longer than a visitor waits.
const SESSION_TIMEOUT_MS = 3000;

async function checkSession(request: NextRequest, response: NextResponse) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), SESSION_TIMEOUT_MS);
  });

  try {
    return await Promise.race([updateSession(request, response), timeout]);
  } catch (error) {
    // Fail closed: without a verified user, protected paths redirect.
    console.error('Session check failed:', error instanceof Error ? error.message : error);
    return { response, userId: null };
  } finally {
    clearTimeout(timer);
  }
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const csp = buildCsp({
    nonce,
    isDev: process.env.NODE_ENV === 'development',
    supabaseUrl: supabaseUrl(),
  });

  // Next reads the nonce from the request header and puts it on its own scripts.
  request.headers.set('Content-Security-Policy', csp);

  const next = NextResponse.next({ request: { headers: request.headers } });
  next.headers.set('Content-Security-Policy', csp);

  const { response, userId } = await checkSession(request, next);
  const { pathname, search } = request.nextUrl;
  if (userId !== null || !isProtected(pathname)) return response;

  const login = new URL('/login', request.url);
  login.searchParams.set('next', `${pathname}${search}`);
  return carryOver(response, NextResponse.redirect(login, 307));
}

export const config = {
  // Everything that can return a document, including 404s and prefetches.
  matcher: ['/((?!_next/static|_next/image).*)'],
};
