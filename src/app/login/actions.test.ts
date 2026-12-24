import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@/lib/supabase/server';
import { signIn } from './actions';

vi.mock('next/headers', () => ({ headers: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

const GENERIC = { ok: false, error: 'Wrong email or password.' };
const LIMITED = { ok: false, error: 'Too many attempts. Try again in a few minutes.' };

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
  signInWithPassword.mockResolvedValue({ error: { message: 'Invalid login credentials' } });

beforeEach(() => {
  vi.clearAllMocks();
  fromIp(`203.0.113.${++address}`);
  membership = { role: 'dispatcher' };
  signInWithPassword.mockResolvedValue({ error: null });
  signOut.mockResolvedValue({ error: null });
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

  it('gives the generic error when Supabase cannot be reached', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    signInWithPassword.mockRejectedValue(new Error('unreachable'));

    expect(await submit(credentials)).toEqual(GENERIC);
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

  it('limits by the first x-forwarded-for entry', async () => {
    wrongPassword();
    fromIp('198.51.100.1, 10.0.0.1');
    for (let i = 0; i < 5; i++) await submit(credentials);

    fromIp('198.51.100.1, 10.0.0.2');
    expect(await submit(credentials)).toEqual(LIMITED);
    fromIp('198.51.100.2, 10.0.0.1');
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
