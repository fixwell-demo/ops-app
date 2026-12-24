'use client';

import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { FormMessage } from '@/components/ui/form-message';
import { useFormAction } from '@/components/ui/use-form-action';
import { approveDraft } from './actions';

type ApproveFormProps = { id: string; draft: string; toEmail: string };

export function ApproveForm({ id, draft, toEmail }: ApproveFormProps) {
  const { failure, pending, formProps } = useFormAction(approveDraft);
  const errors = failure?.fieldErrors;

  return (
    <form {...formProps} className="mt-4 space-y-4">
      <FormMessage error={failure?.error} />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="expectedToEmail" value={toEmail} />
      <p className="wrap-anywhere">To: {toEmail}</p>
      <Field
        label="Reply to send"
        name="finalBody"
        as="textarea"
        rows={12}
        defaultValue={draft}
        hint="Up to 4000 characters. Left empty, the draft is queued as written."
        error={errors?.finalBody}
      />
      <Field label="Note (optional)" name="note" as="textarea" rows={2} error={errors?.note} />
      <Button type="submit" disabled={pending}>
        Approve and queue
      </Button>
    </form>
  );
}
