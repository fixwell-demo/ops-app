'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

export type NavItem = { href: string; label: string };

/** A bar at the bottom of a phone screen, a list in the sidebar on wider ones. */
export function AppNav({ items }: { items: NavItem[] }) {
  // Client side only to mark the current page as the visitor moves between pages.
  const pathname = usePathname();

  return (
    <nav
      aria-label="Main"
      data-bottom-nav
      className="fixed inset-x-0 bottom-0 z-10 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] md:static md:mt-4 md:border-t md:pt-4 md:pb-0"
    >
      <ul className="flex gap-1 p-2 md:flex-col md:p-0">
        {items.map(({ href, label }) => {
          const current = pathname === href || pathname.startsWith(`${href}/`);
          return (
            <li key={href} className="flex-1">
              <Link
                href={href}
                aria-current={current ? 'page' : undefined}
                className="flex min-h-11 items-center justify-center rounded-md px-3 text-sm font-medium text-slate-700 hover:bg-slate-100 aria-[current=page]:bg-accent aria-[current=page]:text-white md:justify-start"
              >
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
