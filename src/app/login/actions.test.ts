import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@/lib/supabase/server';
import { signIn } from './actions';

vi.mock('next/headers', () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

const GENERIC = { ok: false, error: 'Wrong email or password.' };
const LIMITED = { ok: false, error: 'Too many attempts. Try again in a few minutes.' };
const BUSY = { ok: false, error: 'Sign-in is busy right now. Try again shortly.' };

const signInWithPassword = vi.fn();
const signOut = vi.fn();
let membership: { role: string } | null;

const query = {
  select: () => query,
  eq: () => query,
  order: () => query,
  limit: () => query,
  maybeSingle: async () => ({
    data: membership && {
      company_id: 'company-1',
      display_name: 'Someone',
      companies: { name: 'A company' },
      ...membership,
    },
    error: null,
  }),
};

const client = {
  auth: {
    signInWithPassword,
    signOut,
    getClaims: async () => ({ data: { claims: { sub: 'user-1' } }, error: null }),
  },
  from: () => query,
};

// The limiter lives as long as the module, so every test comes from its own address.
let address = 0;
const fromIp = (forwardedFor: string | null) =>
  vi
    .mocked(headers)
    .mockResolvedValue(
      new Headers(forwardedFor === null ? {} : { 'x-forwarded-for': forwardedFor }) as Awaited<
        ReturnType<typeof headers>
      >,
    );

function submit(fields: Record<string, string>) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return signIn(null, form);
}

const credentials = { email: 'fixwell.dispatcher@example.com', password: 'a-password' };
const wrongPassword = () =>
  signInWithPassword.mockResolvedValue({
    error: { message: 'Invalid login credentials', status: 400 },
  });

beforeEach(() => {
  vi.clearAllMocks();
  fromIp(`203.0.113.${++address}`);
  membership = { role: 'dispatcher' };
  signInWithPassword.mockResolvedValue({ error: null });
  signOut.mockResolvedValue({ error: null });
  vi.mocked(cookies).mockResolvedValue({ getAll: () => [] } as unknown as Awaited<
    ReturnType<typeof cookies>
  >);
  vi.mocked(createClient).mockResolvedValue(
    client as unknown as Awaited<ReturnType<typeof createClient>>,
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('signIn', () => {
  it('returns field errors for invalid input without calling Supabase', async () => {
    const result = await submit({ email: 'nope', password: '' });

    expect(result).toMatchObject({ ok: false });
    expect(result).toHaveProperty('fieldErrors.email');
    expect(result).toHaveProperty('fieldErrors.password');
    expect(createClient).not.toHaveBeenCalled();
  });

  it('gives the same generic error for a wrong password', async () => {
    wrongPassword();

    expect(await submit(credentials)).toEqual(GENERIC);
    expect(redirect).not.toHaveBeenCalled();
  });

  it.each<[string, () => void]>([
    ['status 429', () => signInWithPassword.mockResolvedValue({ error: { status: 429 } })],
    ['status 500', () => signInWithPassword.mockResolvedValue({ error: { status: 500 } })],
    ['status 503', () => signInWithPassword.mockResolvedValue({ error: { status: 503 } })],
    ['a network error', () => signInWithPassword.mockResolvedValue({ error: { status: 0 } })],
    ['a thrown error', () => signInWithPassword.mockRejectedValue(new Error('unreachable'))],
  ])('says sign-in is busy for %s and does not count a failure', async (_name, arrange) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    arrange();

    for (let i = 0; i < 7; i++) expect(await submit(credentials)).toEqual(BUSY);

    expect(log).toHaveBeenCalledTimes(7);
    expect(log.mock.calls.flat().join(' ')).not.toContain(credentials.email);
    expect(log.mock.calls.flat().join(' ')).not.toContain(credentials.password);
  });

  it('counts every attempt, successes included, up to 20 per address', async () => {
    for (let i = 0; i < 20; i++) await expect(submit(credentials)).rejects.toThrow('redirect:');
    vi.mocked(createClient).mockClear();
    signInWithPassword.mockClear();

    expect(await submit(credentials)).toEqual(LIMITED);
    expect(createClient).not.toHaveBeenCalled();
    expect(signInWithPassword).not.toHaveBeenCalled();

    fromIp('192.0.2.200');
    await expect(submit(credentials)).rejects.toThrow('redirect:');
  });

  it('signs out again and says busy when the membership lookup throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(query, 'maybeSingle').mockRejectedValue(new Error('database away'));

    // More often than the failure limit: none of these counts as a failure.
    for (let i = 0; i < 7; i++) expect(await submit(credentials)).toEqual(BUSY);

    expect(signOut).toHaveBeenCalledTimes(7);
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(redirect).not.toHaveBeenCalled();
  });

  it('ignores a next path over 2000 characters', async () => {
    await expect(submit({ ...credentials, next: `/jobs/${'a'.repeat(2000)}` })).rejects.toThrow(
      /^redirect:\/inquiries$/,
    );
  });

  it('redirects to the encoded form of a non-ASCII next path', async () => {
    await expect(submit({ ...credentials, next: '/jobs/✓' })).rejects.toThrow(
      'redirect:/jobs/%E2%9C%93',
    );
  });

  it('blocks the 6th attempt after 5 failures without calling Supabase', async () => {
    wrongPassword();
    for (let i = 0; i < 5; i++) expect(await submit(credentials)).toEqual(GENERIC);
    signInWithPassword.mockClear();
    vi.mocked(createClient).mockClear();

    expect(await submit(credentials)).toEqual(LIMITED);
    expect(createClient).not.toHaveBeenCalled();
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it('does not let parallel attempts pass the limit', async () => {
    wrongPassword();

    const results = await Promise.all(Array.from({ length: 8 }, () => submit(credentials)));

    expect(signInWithPassword).toHaveBeenCalledTimes(5);
    expect(results.filter((r) => !r.ok && r.error === LIMITED.error)).toHaveLength(3);
  });

  it('does not count successful sign-ins, and they do not clear earlier failures', async () => {
    wrongPassword();
    for (let i = 0; i < 4; i++) await submit(credentials);
    signInWithPassword.mockResolvedValue({ error: null });
    for (let i = 0; i < 3; i++) await expect(submit(credentials)).rejects.toThrow('redirect:');
    wrongPassword();

    expect(await submit(credentials)).toEqual(GENERIC);
    expect(await submit(credentials)).toEqual(LIMITED);
  });

  it('limits by the last x-forwarded-for entry', async () => {
    wrongPassword();
    fromIp('10.0.0.1, 198.51.100.1');
    for (let i = 0; i < 5; i++) await submit(credentials);

    fromIp('10.0.0.2, 198.51.100.1');
    expect(await submit(credentials)).toEqual(LIMITED);
    fromIp('10.0.0.1, 198.51.100.2');
    expect(await submit(credentials)).toEqual(GENERIC);
  });

  it('shares one key when there is no x-forwarded-for', async () => {
    wrongPassword();
    fromIp(null);
    for (let i = 0; i < 5; i++) await submit(credentials);

    expect(await submit(credentials)).toEqual(LIMITED);
  });

  it.each([
    ['technician', '/jobs'],
    ['dispatcher', '/inquiries'],
    ['manager', '/inquiries'],
    ['admin', '/inquiries'],
  ])('redirects a %s to %s', async (role, home) => {
    membership = { role };

    await expect(submit(credentials)).rejects.toThrow(`redirect:${home}`);
  });

  it('follows a next path on this origin', async () => {
    await expect(submit({ ...credentials, next: '/jobs/123' })).rejects.toThrow(
      'redirect:/jobs/123',
    );
  });

  it.each(['//evil.example', 'https://evil.example', '/\\evil.example'])(
    'sends a hostile next (%s) to the role home',
    async (next) => {
      await expect(submit({ ...credentials, next })).rejects.toThrow('redirect:/inquiries');
      expect(redirect).toHaveBeenCalledWith('/inquiries');
    },
  );

  it('signs out a user without a membership and gives the generic error', async () => {
    membership = null;

    expect(await submit(credentials)).toEqual(GENERIC);
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(redirect).not.toHaveBeenCalled();
  });
});
