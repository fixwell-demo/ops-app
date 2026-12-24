// What the pages and actions do on a server that has no Supabase settings.
import { redirect } from 'next/navigation';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ForbiddenError, getSessionContext, requireRole } from '@/lib/auth/session';
import { createClient } from '@/lib/supabase/server';
import { signOut } from './(app)/actions';
import LoginPage from './login/page';

vi.mock('next/headers', () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('./login/actions', () => ({ signIn: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

beforeEach(() => {
  vi.stubEnv('SUPABASE_URL', undefined);
  vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('without Supabase settings', () => {
  it('the login page says so and offers no form and no demo logins', async () => {
    const html = await renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({}) }));

    expect(html.replaceAll('&#x27;', "'")).toContain(
      "The demo's database is not connected yet. Sign-in will work once it is.",
    );
    expect(html).not.toContain('<form');
    expect(html).not.toContain('@example.com');
    expect(createClient).not.toHaveBeenCalled();
  });

  it('nobody is signed in and no client is made', async () => {
    await expect(getSessionContext()).resolves.toBeNull();
    await expect(requireRole(['admin'])).rejects.toThrow(ForbiddenError);
    expect(createClient).not.toHaveBeenCalled();
  });

  it('signing out only leads back to the login page', async () => {
    await signOut();

    expect(createClient).not.toHaveBeenCalled();
    expect(redirect).toHaveBeenCalledWith('/login');
  });
});
