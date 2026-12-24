import Link from 'next/link';

type StatusFilterProps = {
  path: '/inquiries' | '/jobs';
  labels: Record<string, string>;
  current?: string;
};

/** Plain links, so the filter lives in the address. */
export function StatusFilter({ path, labels, current }: StatusFilterProps) {
  const options = [
    { value: undefined, label: 'All' },
    ...Object.entries(labels).map(([value, label]) => ({ value, label })),
  ];

  return (
    <nav aria-label="Filter by status" className="mb-4">
      <ul className="flex flex-wrap gap-2">
        {options.map(({ value, label }) => (
          <li key={label}>
            <Link
              href={value ? `${path}?status=${value}` : path}
              aria-current={value === current ? 'page' : undefined}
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
