'use client';

import type { ActionResult } from '@/lib/action-result';
import { Button } from './button';
import { FormMessage } from './form-message';
import { useFormAction } from './use-form-action';

type ConfirmDeleteProps = {
  action: (previous: ActionResult | null, formData: FormData) => Promise<ActionResult>;
  id: string;
  label: string;
  warning: string;
};

/** Two steps without client state: opening the disclosure reveals the button that deletes. */
export function ConfirmDelete({ action, id, label, warning }: ConfirmDeleteProps) {
  const { failure, pending, formProps } = useFormAction(action);

  return (
    <details>
      <summary className="inline-flex min-h-11 cursor-pointer items-center rounded-md border border-red-700 bg-white px-4 text-sm font-semibold text-red-700">
        {label}
      </summary>
      <form {...formProps} className="mt-3 space-y-3">
        <FormMessage error={failure?.error} />
        <p className="text-sm text-slate-700">{warning}</p>
        <input type="hidden" name="id" value={id} />
        <Button type="submit" variant="danger" disabled={pending}>
          Confirm delete
        </Button>
      </form>
    </details>
  );
}
