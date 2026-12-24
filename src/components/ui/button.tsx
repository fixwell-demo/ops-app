import Link from 'next/link';
import type { ComponentProps } from 'react';

type Variant = 'primary' | 'secondary' | 'danger';

const VARIANTS: Record<Variant, string> = {
  primary: 'border-accent bg-accent text-white hover:bg-teal-900',
  secondary: 'border-slate-300 bg-white text-slate-800 hover:bg-slate-100',
  danger: 'border-red-700 bg-red-700 text-white hover:bg-red-800',
};

type ButtonProps = { variant?: Variant } & (
  ({ href?: never } & ComponentProps<'button'>) | ({ href: string } & ComponentProps<typeof Link>)
);

export function Button({ variant = 'primary', className = '', ...props }: ButtonProps) {
  const classes = `inline-flex min-h-11 items-center justify-center rounded-md border px-4 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60 ${VARIANTS[variant]} ${className}`;

  if (props.href !== undefined) return <Link {...props} className={classes} />;
  return <button type="button" {...props} className={classes} />;
}
