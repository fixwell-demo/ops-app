// For tests that run the real Supabase library: only fetch and the cookie store are stubbed.

export const BASE_URL = 'http://127.0.0.1:54321';
export const AUTH_COOKIE = 'sb-127-auth-token';

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** An access token signed with a shared secret, which the library checks by asking for the user. */
const accessToken = `${encode({ alg: 'HS256' })}.${encode({ sub: 'user-1', exp: 4_000_000_000 })}.c2ln`;

const session = (expiresInSeconds: number) => ({
  access_token: accessToken,
  refresh_token: 'stale-value',
  expires_at: Math.floor(Date.now() / 1000) + expiresInSeconds,
  token_type: 'bearer',
  user: { id: 'user-1' },
});

/** The session cookie as the library writes it. Negative: the access token has expired. */
export const sessionCookie = (expiresInSeconds: number) =>
  `base64-${encode(session(expiresInSeconds))}`;

export const grantedSession = () =>
  Response.json({ ...session(3600), refresh_token: 'rotated-value', expires_in: 3600 });

/** A cookie store as a server action has it: what is written can be read back. */
export function cookieStore(initial: Record<string, string>) {
  const jar = new Map(Object.entries(initial));
  return {
    jar,
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => {
      if (value) jar.set(name, value);
      else jar.delete(name);
    },
    delete: (name: string) => {
      jar.delete(name);
    },
  };
}

type Answer = () => Response | Promise<Response>;

/** Answers requests by the first part of the address that matches. */
export const routes =
  (table: Record<string, Answer>): typeof fetch =>
  async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    const answer = Object.entries(table).find(([part]) => url.includes(part))?.[1];
    if (!answer) throw new Error(`Unexpected request: ${new URL(url).pathname}`);
    return answer();
  };
