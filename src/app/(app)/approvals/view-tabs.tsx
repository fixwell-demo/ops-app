import Link from 'next/link';

const VIEWS = [
  { view: 'pending', href: '/approvals', label: 'Pending' },
  { view: 'decided', href: '/approvals?view=decided', label: 'Decided' },
] as const;

/** Plain links, so the view lives in the address. */
export function ViewTabs({ current }: { current: 'pending' | 'decided' }) {
  return (
    <nav aria-label="Views" className="mb-4">
      <ul className="flex flex-wrap gap-2">
        {VIEWS.map(({ view, href, label }) => (
          <li key={view}>
            <Link
              href={href}
              aria-current={view === current ? 'page' : undefined}
              className="inline-flex min-h-11 items-center rounded-full border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-100 aria-[current=page]:border-accent aria-[current=page]:bg-accent aria-[current=page]:text-white"
            >
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
