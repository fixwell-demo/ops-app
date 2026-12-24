'use client';

import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { FormMessage } from '@/components/ui/form-message';
import { useFormAction } from '@/components/ui/use-form-action';
import type { Database } from '@/lib/database.types';
import { INQUIRY_STATUS_LABELS } from '@/lib/labels';
import { updateInquiryStatus } from './actions';

type StatusFormProps = {
  id: string;
  status: Database['public']['Enums']['inquiry_status'];
  /** Changes with every write, so the field shows what is stored. */
  version: string;
};

export function StatusForm({ id, status, version }: StatusFormProps) {
  const { failure, saved, pending, formProps } = useFormAction(updateInquiryStatus);

  return (
    <div className="space-y-3">
      <FormMessage error={failure?.error} saved={saved} />
      <form key={version} {...formProps} className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="updatedAt" value={version} />
        <Field
          label="Status"
          name="status"
          as="select"
          defaultValue={status}
          error={failure?.fieldErrors?.status}
        >
          {Object.entries(INQUIRY_STATUS_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Field>
        <Button type="submit" variant="secondary" disabled={pending}>
          Update status
        </Button>
      </form>
    </div>
  );
}
