import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@/lib/supabase/server';
import { signOut } from './actions';

vi.mock('next/headers', () => ({ cookies: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

const authSignOut = vi.fn();
const deleteCookie = vi.fn();
const COOKIES = ['sb-127-auth-token.0', 'sb-127-auth-token.1', 'theme'];

beforeEach(() => {
  vi.clearAllMocks();
  authSignOut.mockResolvedValue({ error: null });
  vi.mocked(createClient).mockResolvedValue({
    auth: { signOut: authSignOut },
  } as unknown as Awaited<ReturnType<typeof createClient>>);
  vi.mocked(cookies).mockResolvedValue({
    getAll: () => COOKIES.map((name) => ({ name, value: 'x' })),
    delete: deleteCookie,
  } as unknown as Awaited<ReturnType<typeof cookies>>);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('signOut', () => {
  it('signs out this session only, then redirects to the login page', async () => {
    await expect(signOut()).rejects.toThrow('redirect:/login');

    expect(authSignOut).toHaveBeenCalledExactlyOnceWith({ scope: 'local' });
    expect(authSignOut.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(redirect).mock.invocationCallOrder[0],
    );
  });

  it('still redirects when the auth server reports an error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    authSignOut.mockResolvedValue({ error: { message: 'unreachable' } });

    await expect(signOut()).rejects.toThrow('redirect:/login');
  });

  // A refused refresh leaves the cookie in place, so signing out removes it itself.
  it('removes the session cookie itself when the auth server reports an error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    authSignOut.mockResolvedValue({ error: { message: 'unreachable' } });

    await signOut().catch(() => {});

    expect(deleteCookie.mock.calls).toEqual([['sb-127-auth-token.0'], ['sb-127-auth-token.1']]);
  });
});
