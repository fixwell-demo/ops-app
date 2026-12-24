'use client';

import { useActionState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { FormMessage } from '@/components/ui/form-message';
import { runIsolationCheck, type CompanyCheck, type Counts } from './actions';

const ROWS: { key: keyof Counts['own']; label: string }[] = [
  { key: 'inquiries', label: 'Inquiries' },
  { key: 'jobs', label: 'Jobs' },
  { key: 'drafts', label: 'Reply drafts' },
];

const utc = (iso: string) => `${iso.slice(0, 19).replace('T', ' ')} UTC`;

function Result({ company, otherCompany, result }: CompanyCheck) {
  if (!result) {
    return (
      <Card>
        <h2 className="font-semibold">{company} manager</h2>
        <p className="mt-2 text-sm text-slate-700">
          This company&apos;s check ran less than a minute ago. Try again shortly.
        </p>
      </Card>
    );
  }
  const { own, other } = result.counts;
  const leaked = ROWS.reduce((sum, { key }) => sum + other[key], 0);

  return (
    <Card>
      <table className="w-full text-left text-sm">
        <caption className="pb-3 text-left">
          <span className="block text-base font-semibold">{company} manager</span>
          <span className="text-slate-600">Rows it could read, its own and {otherCompany}’s</span>
        </caption>
        <thead>
          <tr className="border-b border-slate-200">
            <th scope="col" className="py-2 pr-2 font-medium">
              Records
            </th>
            <th scope="col" className="py-2 pr-2 text-right font-medium">
              Other company
            </th>
            <th scope="col" className="py-2 text-right font-medium">
              Own
            </th>
          </tr>
        </thead>
        <tbody>
          {ROWS.map(({ key, label }) => (
            <tr key={key} className="border-b border-slate-100">
              <th scope="row" className="py-2 pr-2 font-normal">
                {label}
              </th>
              <td className="py-2 pr-2 text-right tabular-nums">{other[key]}</td>
              <td className="py-2 text-right tabular-nums">{own[key]}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {leaked === 0 ? (
        <p className="mt-3 text-sm font-medium text-accent">✓ 0 of the other company&apos;s rows</p>
      ) : (
        <p role="alert" className="mt-3 text-sm font-semibold text-red-800">
          Warning: {leaked} of the other company&apos;s rows were readable
        </p>
      )}
      <p className="mt-1 text-xs text-slate-600">Run at {utc(result.checkedAt)}</p>
    </Card>
  );
}

export function CheckResults({ checks }: { checks: CompanyCheck[] }) {
  return (
    <div className="grid items-start gap-4 sm:grid-cols-2">
      {checks.map((check) => (
        <Result key={check.company} {...check} />
      ))}
    </div>
  );
}

export function CheckPanel() {
  const [state, action, pending] = useActionState(runIsolationCheck, null);

  return (
    <div className="mt-6 space-y-4">
      <form action={action}>
        <Button type="submit" disabled={pending} className="w-full sm:w-auto">
          {pending ? 'Checking…' : 'Run the isolation check'}
        </Button>
      </form>
      <div aria-live="polite" className="space-y-4">
        {state && !state.ok && <FormMessage error={state.error} />}
        {state?.ok && <CheckResults checks={state.checks} />}
      </div>
      <p className="text-sm text-slate-600">Results are cached for a minute.</p>
    </div>
  );
}
