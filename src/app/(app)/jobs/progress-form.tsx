'use client';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { FormMessage } from '@/components/ui/form-message';
import { useFormAction } from '@/components/ui/use-form-action';
import type { Database } from '@/lib/database.types';
import { updateJobProgress } from './actions';
import { nextProgressStep } from './rules';

type Job = Database['public']['Tables']['jobs']['Row'];

export function ProgressForm({ job }: { job: Job }) {
  const { failure, saved, pending, formProps } = useFormAction(updateJobProgress);
  const step = nextProgressStep(job.status);

  // Stays mounted after the last step, so that its confirmation is shown.
  if (!step && !saved && !failure) return null;

  return (
    <Card className="space-y-4">
      <FormMessage error={failure?.error} saved={saved} />
      {step && (
        <form key={job.updated_at} {...formProps} className="space-y-4">
          <input type="hidden" name="id" value={job.id} />
          <input type="hidden" name="updatedAt" value={job.updated_at} />
          <input type="hidden" name="status" value={step.status} />
          <Field
            label="Notes"
            name="notes"
            as="textarea"
            defaultValue={job.notes}
            error={failure?.fieldErrors?.notes}
          />
          <Button type="submit" disabled={pending} className="w-full sm:w-auto">
            {step.label}
          </Button>
        </form>
      )}
    </Card>
  );
}
