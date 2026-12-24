'use client';

import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { FormMessage } from '@/components/ui/form-message';
import { useFormAction } from '@/components/ui/use-form-action';
import { INQUIRY_SOURCE_LABELS, SERVICE_TYPE_LABELS } from '@/lib/labels';
import { createInquiry } from './actions';

export function CreateInquiryForm() {
  const { failure, pending, formProps } = useFormAction(createInquiry);
  const errors = failure?.fieldErrors;

  return (
    <form {...formProps} className="space-y-4">
      <FormMessage error={failure?.error} />
      <Field label="Customer name" name="customerName" required error={errors?.customerName} />
      <Field
        label="Email (optional)"
        name="customerEmail"
        type="email"
        error={errors?.customerEmail}
      />
      <Field
        label="Phone (optional)"
        name="customerPhone"
        type="tel"
        error={errors?.customerPhone}
      />
      <Field label="Service" name="serviceType" as="select" error={errors?.serviceType}>
        {Object.entries(SERVICE_TYPE_LABELS).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </Field>
      <Field label="Source" name="source" as="select" defaultValue="phone" error={errors?.source}>
        {Object.entries(INQUIRY_SOURCE_LABELS).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </Field>
      <Field label="Message" name="message" as="textarea" required error={errors?.message} />
      <Button type="submit" disabled={pending} className="w-full sm:w-auto">
        Create inquiry
      </Button>
    </form>
  );
}
