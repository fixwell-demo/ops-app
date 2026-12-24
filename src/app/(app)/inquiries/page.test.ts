// Which parts of an inquiry's page each status offers.
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@/lib/supabase/server';
import { fakeSupabase } from '@/test/fake-supabase';
import InquiryPage from './[id]/page';

vi.mock('next/navigation', () => ({ redirect: vi.fn(), notFound: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

const ID = '11111111-1111-4000-8000-000000000001';
const row = {
  id: ID,
  customer_name: 'Avery Pemberton',
  customer_email: null,
  customer_phone: null,
  service_type: 'plumbing',
  source: 'phone',
  message: 'Water under the sink.',
  created_at: '2027-07-01T09:30:00.000000+00:00',
  updated_at: '2027-07-01T09:30:00.000000+00:00',
};

let supabase: ReturnType<typeof fakeSupabase>;

beforeEach(() => {
  supabase = fakeSupabase('manager');
  vi.mocked(createClient).mockResolvedValue(supabase.client);
  supabase.respond('jobs.select', {
    data: [{ id: 'job-1', title: 'Fix the sink', status: 'scheduled' }],
  });
});

async function render(status: string) {
  supabase.respond('inquiries.select', { data: { ...row, status } });
  return renderToStaticMarkup(await InquiryPage({ params: Promise.resolve({ id: ID }) }));
}

describe('the inquiry page', () => {
  it.each([
    ['new', true, true],
    ['in_review', true, true],
    ['converted', false, true],
    ['closed', false, false],
  ])('%s: offers a job %s, links its jobs %s', async (status, form, links) => {
    const html = await render(status);

    expect(html.includes('name="address"')).toBe(form);
    expect(html.includes('href="/jobs/job-1"')).toBe(links);
  });
});

describe('the Reply block of the inquiry page', () => {
  it('links each draft of the inquiry with its status', async () => {
    supabase.respond('reply_drafts.select', {
      data: [{ id: 'draft-1', origin: 'fixture', status: 'pending', created_at: row.created_at }],
    });

    const html = await render('new');

    expect(html).toContain('href="/approvals/draft-1"');
    expect(html).toContain('Sample draft');
    expect(html).toContain('Pending');
  });

  it('is left out when there is no draft', async () => {
    supabase.respond('reply_drafts.select', { data: [] });

    expect(await render('new')).not.toContain('>Reply</h2>');
  });
});

describe('deleting from the inquiry page', () => {
  const KEPT = 'This inquiry has a decided reply and is kept as a record.';
  const draft = (status: string) => ({
    id: 'draft-1',
    origin: 'fixture',
    status,
    created_at: row.created_at,
  });

  it.each(['approved', 'rejected'])(
    'is replaced by a sentence when a draft is %s',
    async (status) => {
      supabase.respond('reply_drafts.select', { data: [draft(status)] });

      const html = await render('new');

      expect(html).toContain(KEPT);
      expect(html).not.toContain('Delete inquiry');
    },
  );

  it('is offered while the draft is pending', async () => {
    supabase.respond('reply_drafts.select', { data: [draft('pending')] });

    const html = await render('new');

    expect(html).toContain('Delete inquiry');
    expect(html).not.toContain(KEPT);
  });

  it('says nothing to a role that cannot delete', async () => {
    supabase = fakeSupabase('dispatcher');
    vi.mocked(createClient).mockResolvedValue(supabase.client);
    supabase.respond('jobs.select', { data: [] });
    supabase.respond('reply_drafts.select', { data: [draft('approved')] });

    expect(await render('new')).not.toContain(KEPT);
  });
});
