'use client';

import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { FormMessage } from '@/components/ui/form-message';
import { useFormAction } from '@/components/ui/use-form-action';
import { createJobFromInquiry } from './actions';

export function CreateJobForm({ inquiryId, title }: { inquiryId: string; title: string }) {
  const { failure, pending, formProps } = useFormAction(createJobFromInquiry);
  const errors = failure?.fieldErrors;

  return (
    <form {...formProps} className="mt-4 space-y-4">
      <FormMessage error={failure?.error} />
      <input type="hidden" name="inquiryId" value={inquiryId} />
      <Field label="Job title" name="title" required defaultValue={title} error={errors?.title} />
      <Field label="Job address" name="address" required error={errors?.address} />
      <Button type="submit" disabled={pending}>
        Create job
      </Button>
    </form>
  );
}
