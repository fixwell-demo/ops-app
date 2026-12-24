import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CheckResults } from './check-panel';
import RlsPage from './page';

vi.mock('./actions', () => ({ runIsolationCheck: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
});

const page = () => renderToStaticMarkup(createElement(RlsPage)).replaceAll('&#x27;', "'");

const results = (other: number) =>
  renderToStaticMarkup(
    createElement(CheckResults, {
      checks: [
        {
          company: 'Fixwell Home Services',
          otherCompany: 'Harbourline Property Care',
          result: {
            checkedAt: '2026-12-24T10:00:00.000Z',
            counts: {
              own: { inquiries: 8, jobs: 7, drafts: 6 },
              other: { inquiries: other, jobs: 0, drafts: 0 },
            },
          },
        },
      ],
    }),
  ).replaceAll('&#x27;', "'");

describe('the isolation page', () => {
  it('explains the model, links the sources and offers the check', () => {
    const html = page();

    expect(html).toContain('row-level security');
    expect(html).toContain(
      'href="https://github.com/fixwell-demo/ops-app/tree/main/supabase/migrations"',
    );
    expect(html).toContain(
      'href="https://github.com/fixwell-demo/ops-app/tree/main/supabase/tests"',
    );
    expect(html).toContain('Run the isolation check');
    expect(html).toContain('href="/login"');
    expect(html).not.toContain('style=');
  });

  it('has no button without a database', () => {
    vi.stubEnv('SUPABASE_URL', undefined);
    vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', undefined);
    const html = page();

    expect(html).toContain("The demo's database is not connected yet.");
    expect(html).not.toContain('<button');
    expect(html).not.toContain('<form');
  });
});

describe('the results', () => {
  it('say in words that no row of the other company was read', () => {
    const html = results(0);

    expect(html).toContain("✓ 0 of the other company's rows");
    expect(html).not.toContain('Warning');
    expect(html).toContain('2026-12-24 10:00:00 UTC');
  });

  it('warn when some were', () => {
    const html = results(3);

    expect(html).toContain("Warning: 3 of the other company's rows were readable");
    expect(html).not.toContain('✓');
  });
});
