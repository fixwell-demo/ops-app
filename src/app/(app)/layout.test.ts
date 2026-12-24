// The navigation entry of the approval queue and its count.
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '@/lib/auth/session';
import { createClient } from '@/lib/supabase/server';
import { COMPANY_ID, fakeSupabase, type Result } from '@/test/fake-supabase';
import AppLayout from './layout';

vi.mock('next/navigation', () => ({ redirect: vi.fn(), usePathname: () => '/jobs' }));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
vi.mock('./actions', () => ({ signOut: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
});

async function render(role: Role, drafts: Partial<Result> = { count: 3 }) {
  const supabase = fakeSupabase(role);
  supabase.respond('reply_drafts.select', drafts);
  vi.mocked(createClient).mockResolvedValue(supabase.client);
  const html = renderToStaticMarkup(await AppLayout({ children: 'page content' }));
  return { html, queries: supabase.queries };
}

describe('the Approvals navigation item', () => {
  it.each(['admin', 'manager', 'dispatcher'] as const)(
    'follows Inquiries for %s, with the pending count',
    async (role) => {
      const { html, queries } = await render(role);

      expect(html).toMatch(/Inquiries<.*href="\/approvals".*Jobs</);
      expect(html).toContain('<span aria-hidden="true"> (3)</span>');
      expect(html).toContain('<span class="sr-only">, 3 pending</span>');
      expect(queries).toEqual([
        expect.objectContaining({
          table: 'reply_drafts',
          filters: { company_id: COMPANY_ID, status: 'pending' },
        }),
      ]);
    },
  );

  it('is not there for a technician, and nothing is counted', async () => {
    const { html, queries } = await render('technician');

    expect(html).not.toContain('Approvals');
    expect(queries).toEqual([]);
  });

  it('stays without a number when counting fails, and the page still renders', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const { html } = await render('manager', { error: { code: 'XX000', message: 'no' } });

    expect(html).toContain('Approvals');
    expect(html).not.toContain('pending');
    expect(html).toContain('page content');
  });
});
