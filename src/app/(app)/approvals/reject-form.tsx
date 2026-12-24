'use client';

import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { FormMessage } from '@/components/ui/form-message';
import { useFormAction } from '@/components/ui/use-form-action';
import { rejectDraft } from './actions';

export function RejectForm({ id }: { id: string }) {
  const { failure, pending, formProps } = useFormAction(rejectDraft);

  return (
    <form {...formProps} className="mt-4 space-y-4">
      <FormMessage error={failure?.error} />
      <input type="hidden" name="id" value={id} />
      <Field
        label="Reason for rejecting"
        name="note"
        as="textarea"
        rows={3}
        required
        error={failure?.fieldErrors?.note}
      />
      <Button type="submit" variant="danger" disabled={pending}>
        Reject
      </Button>
    </form>
  );
}
