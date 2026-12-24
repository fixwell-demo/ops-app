'use client';

import { useActionState, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { DEMO_COMPANIES, DEMO_PASSWORD } from '@/lib/auth/demo-logins';
import { signIn } from './actions';

function ErrorMessage({ text }: { text: string }) {
  return (
    <p role="alert" className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
      {text}
    </p>
  );
}

function Next({ path }: { path?: string }) {
  return path === undefined ? null : <input type="hidden" name="next" value={path} />;
}

/** Lets a long address wrap after the "@" rather than in the middle of a word. */
function Email({ address }: { address: string }) {
  const at = address.indexOf('@') + 1;
  return (
    <>
      {address.slice(0, at)}
      <wbr />
      {address.slice(at)}
    </>
  );
}

function PasswordForm({ next }: { next?: string }) {
  const [state, action, pending] = useActionState(signIn, null);
  // React clears the form after an action; this keeps the address for another try.
  const [email, setEmail] = useState('');
  const failed = state && !state.ok ? state : null;

  return (
    <Card>
      <h2 className="text-lg font-semibold">Email and password</h2>
      <form
        action={action}
        onSubmit={(event) => setEmail(String(new FormData(event.currentTarget).get('email') ?? ''))}
        noValidate
        className="mt-4 space-y-4"
      >
        {failed && <ErrorMessage text={failed.error} />}
        <Next path={next} />
        <Field
          label="Email"
          name="email"
          type="email"
          autoComplete="username"
          required
          defaultValue={email}
          error={failed?.fieldErrors?.email}
        />
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          error={failed?.fieldErrors?.password}
        />
        <Button type="submit" disabled={pending} className="w-full">
          Sign in
        </Button>
      </form>
    </Card>
  );
}

function DemoLogins({ next }: { next?: string }) {
  const [state, action, pending] = useActionState(signIn, null);

  return (
    <Card>
      <h2 className="text-lg font-semibold">Demo logins</h2>
      <p className="mt-2 text-sm text-slate-700">
        Password for every demo login:{' '}
        <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono whitespace-nowrap">
          {DEMO_PASSWORD}
        </code>
      </p>
      <p className="mt-1 text-sm text-slate-600">Admin accounts exist but are not offered.</p>
      {state && !state.ok && (
        <div className="mt-3">
          <ErrorMessage text={state.error} />
        </div>
      )}
      {DEMO_COMPANIES.map((company) => (
        <section key={company.name} className="mt-5">
          <h3 className="font-semibold text-accent">{company.name}</h3>
          <ul className="mt-2 divide-y divide-slate-200">
            {company.accounts.map((account) => (
              // The button moves under the text rather than squeezing the address.
              <li
                key={account.email}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium">{account.role}</p>
                  <p className="text-sm break-words text-slate-600">
                    <Email address={account.email} />
                  </p>
                </div>
                <form action={action} className="shrink-0">
                  <Next path={next} />
                  <input type="hidden" name="email" value={account.email} />
                  <input type="hidden" name="password" value={DEMO_PASSWORD} />
                  <Button
                    type="submit"
                    variant="secondary"
                    disabled={pending}
                    aria-label={`Sign in as ${account.email}`}
                  >
                    Sign in
                  </Button>
                </form>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </Card>
  );
}

export function LoginForms({ next }: { next?: string }) {
  return (
    <div className="mt-6 grid items-start gap-6 md:grid-cols-2">
      <DemoLogins next={next} />
      <PasswordForm next={next} />
    </div>
  );
}
