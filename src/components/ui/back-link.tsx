import Link from 'next/link';

export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="inline-flex min-h-11 items-center text-sm text-accent underline">
      {label}
    </Link>
  );
}
