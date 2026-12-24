import { z } from 'zod';
import { Constants } from '@/lib/database.types';
import { optionalText, requiredText, text, version } from '@/lib/form-schemas';
import { fromDateTimeInput } from '@/lib/format';

const { job_status, service_type } = Constants.public.Enums;

export const jobIdSchema = z.uuid();

const scheduledFor = optionalText(16).transform((value, context) => {
  if (value === null) return null;
  const instant = fromDateTimeInput(value);
  if (instant === null) {
    context.addIssue({ code: 'custom', message: 'Enter a date and a time.' });
    return z.NEVER;
  }
  return instant;
});

export const updateJobSchema = z.object({
  id: jobIdSchema,
  title: requiredText(200, 'a title'),
  serviceType: z.enum(service_type, 'Choose a service.'),
  address: requiredText(500, 'the address'),
  scheduledFor,
  assignedTo: optionalText(36).pipe(z.uuid('Choose a technician from the list.').nullable()),
  status: z.enum(job_status, 'Choose a status.'),
  updatedAt: version,
});

export const deleteJobSchema = z.object({ id: jobIdSchema });

export const progressSchema = z.object({
  id: jobIdSchema,
  status: z.enum(['in_progress', 'done'], 'Choose the next step.'),
  notes: text(5000),
  updatedAt: version,
});

/** The status search param of the list: anything else means no filter. */
export const statusFilterSchema = z.enum(job_status).optional().catch(undefined);
