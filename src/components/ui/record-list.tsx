import Link from 'next/link';
import type { ReactNode } from 'react';

export type RecordRow = {
  id: string;
  href: string;
  title: string;
  /** One cell for every column after the first. */
  cells: ReactNode[];
};

type RecordListProps = { columns: string[]; rows: RecordRow[]; empty: string };

/** Cards on narrow screens, a table on wide ones. */
export function RecordList({ columns, rows, empty }: RecordListProps) {
  if (rows.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-slate-600">
        {empty}
      </p>
    );
  }
  const [titleColumn, ...otherColumns] = columns;

  return (
    <>
      <ul className="space-y-3 lg:hidden">
        {rows.map((row) => (
          <li
            key={row.id}
            data-testid="record"
            className="relative rounded-lg border border-slate-200 bg-white p-4"
          >
            {/* The link covers the whole card. */}
            <Link
              href={row.href}
              className="font-semibold break-words text-accent after:absolute after:inset-0"
            >
              {row.title}
            </Link>
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              {otherColumns.map((column, index) => (
                <div key={column} className="contents">
                  <dt className="text-slate-600">{column}</dt>
                  <dd className="min-w-0 break-words">{row.cells[index]}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
      <div className="hidden rounded-lg border border-slate-200 bg-white lg:block">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 text-slate-600">
            <tr>
              {[titleColumn, ...otherColumns].map((column) => (
                <th key={column} scope="col" className="px-3 py-2 font-medium">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {rows.map((row) => (
              <tr key={row.id} data-testid="record">
                <td className="px-3 py-1">
                  <Link
                    href={row.href}
                    // A name can be one long word. `anywhere`, unlike `break-word`, also lets
                    // the table make the column narrower than that word.
                    className="flex min-h-11 min-w-32 items-center font-semibold wrap-anywhere text-accent underline"
                  >
                    {row.title}
                  </Link>
                </td>
                {otherColumns.map((column, index) => (
                  <td key={column} className="px-3 py-1">
                    {row.cells[index]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
