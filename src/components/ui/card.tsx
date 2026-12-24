import type { ComponentProps } from 'react';

export function Card({ className = '', ...props }: ComponentProps<'div'>) {
  return (
    <div {...props} className={`rounded-lg border border-slate-200 bg-white p-5 ${className}`} />
  );
}
