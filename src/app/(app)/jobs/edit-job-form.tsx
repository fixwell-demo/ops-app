'use client';

import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { FormMessage } from '@/components/ui/form-message';
import { useFormAction } from '@/components/ui/use-form-action';
import type { Database } from '@/lib/database.types';
import { JOB_STATUS_LABELS, SERVICE_TYPE_LABELS } from '@/lib/labels';
import { updateJob } from './actions';

type Job = Database['public']['Tables']['jobs']['Row'];

type EditJobFormProps = {
  job: Job;
  /** The schedule as the date-time input wants it, worked out on the server. */
  scheduledFor: string;
  technicians: { user_id: string; display_name: string }[];
};

export function EditJobForm({ job, scheduledFor, technicians }: EditJobFormProps) {
  const { failure, saved, pending, formProps } = useFormAction(updateJob);
  const errors = failure?.fieldErrors;

  return (
    <div className="mt-4 space-y-4">
      <FormMessage error={failure?.error} saved={saved} />
      {/* Keyed by the last write, so the fields show what is stored, not what was sent. */}
      <form key={job.updated_at} {...formProps} className="space-y-4">
        <input type="hidden" name="id" value={job.id} />
        <input type="hidden" name="updatedAt" value={job.updated_at} />
        <Field label="Title" name="title" required defaultValue={job.title} error={errors?.title} />
        <Field
          label="Service"
          name="serviceType"
          as="select"
          defaultValue={job.service_type}
          error={errors?.serviceType}
        >
          {Object.entries(SERVICE_TYPE_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Field>
        <Field
          label="Address"
          name="address"
          required
          defaultValue={job.address}
          error={errors?.address}
        />
        <Field
          label="Scheduled (Northbay time)"
          name="scheduledFor"
          type="datetime-local"
          defaultValue={scheduledFor}
          error={errors?.scheduledFor}
        />
        <Field
          label="Assignee"
          name="assignedTo"
          as="select"
          defaultValue={job.assigned_to ?? ''}
          error={errors?.assignedTo}
        >
          <option value="">Unassigned</option>
          {technicians.map((technician) => (
            <option key={technician.user_id} value={technician.user_id}>
              {technician.display_name}
            </option>
          ))}
        </Field>
        <Field
          label="Status"
          name="status"
          as="select"
          defaultValue={job.status}
          error={errors?.status}
        >
          {Object.entries(JOB_STATUS_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Field>
        <Button type="submit" disabled={pending} className="w-full sm:w-auto">
          Save changes
        </Button>
      </form>
    </div>
  );
}
