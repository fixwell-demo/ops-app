'use client';

import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { FormMessage } from '@/components/ui/form-message';
import { useFormAction } from '@/components/ui/use-form-action';
import { cancelDeposit, releasePayout, requestDeposit } from './actions';

type Subcontractor = { id: string; name: string; hasAccount: boolean };

export function RequestForm({
  jobId,
  subcontractors,
}: {
  jobId: string;
  subcontractors: Subcontractor[];
}) {
  const { failure, pending, formProps } = useFormAction(requestDeposit);
  return (
    <form {...formProps} className="space-y-3">
      <h3 className="font-semibold">Request a deposit</h3>
      <input type="hidden" name="jobId" value={jobId} />
      <Field
        as="select"
        label="Subcontractor"
        name="subcontractorId"
        defaultValue=""
        error={failure?.fieldErrors?.subcontractorId}
        hint={
          subcontractors.every((one) => one.hasAccount)
            ? undefined
            : 'A subcontractor without a payout account cannot be chosen yet.'
        }
      >
        <option value="" disabled>
          Choose a subcontractor
        </option>
        {subcontractors.map(({ id, name, hasAccount }) => (
          <option key={id} value={id} disabled={!hasAccount}>
            {hasAccount ? name : `${name} (no payout account)`}
          </option>
        ))}
      </Field>
      <Field
        label="Amount (EUR)"
        name="amount"
        inputMode="decimal"
        autoComplete="off"
        hint="From 5.00 to 500.00. 10 % platform fee, taken from the subcontractor's share."
        error={failure?.fieldErrors?.amount}
      />
      <FormMessage error={failure?.error} />
      <Button type="submit" disabled={pending} className="w-full sm:w-auto">
        {pending ? 'Requesting…' : 'Request deposit'}
      </Button>
    </form>
  );
}

export function CancelForm({ depositId }: { depositId: string }) {
  const { failure, saved, pending, formProps } = useFormAction(cancelDeposit);
  return (
    <form {...formProps} className="space-y-3">
      <input type="hidden" name="id" value={depositId} />
      <FormMessage error={failure?.error} />
      <p role="status" className="text-sm font-medium text-slate-800 empty:hidden">
        {saved ? 'Cancelling… The deposit changes when the payment provider confirms.' : ''}
      </p>
      <Button type="submit" variant="secondary" disabled={pending} className="w-full sm:w-auto">
        Cancel request
      </Button>
    </form>
  );
}

export function ReleaseForm({ depositId }: { depositId: string }) {
  const { failure, saved, pending, formProps } = useFormAction(releasePayout);
  return (
    <form {...formProps} className="space-y-3">
      <input type="hidden" name="id" value={depositId} />
      <FormMessage error={failure?.error} />
      <p role="status" className="text-sm font-medium text-emerald-800 empty:hidden">
        {saved ? 'The payout is on its way to the bank.' : ''}
      </p>
      <Button type="submit" disabled={pending} className="w-full sm:w-auto">
        {pending ? 'Releasing…' : 'Release payout'}
      </Button>
    </form>
  );
}
