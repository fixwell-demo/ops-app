// What the pages show when the auth service gives no answer.
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getSessionContext, requireSession } from '@/lib/auth/session';
import { AuthUnavailableError } from '@/lib/supabase/auth-fetch';
import AppLayout from './(app)/layout';
import LoginPage from './login/page';

vi.mock('next/navigation', () => ({ redirect: vi.fn(), usePathname: () => '/jobs' }));
vi.mock('@/lib/auth/session', () => ({ getSessionContext: vi.fn(), requireSession: vi.fn() }));
vi.mock('./(app)/actions', () => ({ signOut: vi.fn() }));
vi.mock('./login/actions', () => ({ signIn: vi.fn() }));

const NOTICE = 'The sign-in service is not responding. Try again in a moment.';

beforeEach(() => {
  vi.mocked(getSessionContext).mockRejectedValue(new AuthUnavailableError());
  vi.mocked(requireSession).mockRejectedValue(new AuthUnavailableError());
});

const render = async (page: Promise<ReactNode>) => renderToStaticMarkup(await page);

describe('during an auth outage', () => {
  it('the login page shows the form and a notice, without redirecting', async () => {
    const html = await render(LoginPage({ searchParams: Promise.resolve({}) }));

    expect(html).toContain(NOTICE);
    expect(html).toContain('name="password"');
    expect(redirect).not.toHaveBeenCalled();
  });

  it('the app layout shows the notice and nothing of the page', async () => {
    const html = await render(AppLayout({ children: 'page content' }));

    expect(html).toContain(NOTICE);
    expect(html).not.toContain('page content');
    expect(redirect).not.toHaveBeenCalled();
  });
});
