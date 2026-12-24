'use client';

import { createContext, useContext, type ReactNode } from 'react';

/** The ids of the jobs that changed a moment ago. */
export const ChangedJobsContext = createContext<ReadonlySet<string>>(new Set());

/**
 * A card of the board. It reads the highlight from the context rather than from the server,
 * so a card that a refresh moves to another column is still marked there.
 */
export function BoardCard({ id, children }: { id: string; children: ReactNode }) {
  const changed = useContext(ChangedJobsContext).has(id);

  return (
    <li
      data-testid="board-card"
      data-changed={changed ? 'true' : undefined}
      className="relative rounded-md border border-slate-200 bg-white p-3 text-sm data-[changed=true]:border-accent data-[changed=true]:bg-teal-50 data-[changed=true]:ring-2 data-[changed=true]:ring-accent motion-safe:transition-colors motion-safe:duration-500"
    >
      {children}
      {changed && <p className="mt-1 text-xs font-semibold text-accent">Just updated</p>}
    </li>
  );
}
