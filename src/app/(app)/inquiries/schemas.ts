import { z } from 'zod';
import { Constants } from '@/lib/database.types';
import { optionalText, requiredText, version } from '@/lib/form-schemas';

const { inquiry_source, inquiry_status, service_type } = Constants.public.Enums;

export const inquiryIdSchema = z.uuid();

export const createInquirySchema = z.object({
  customerName: requiredText(200, 'the customer’s name'),
  // The rule of the browser's email field and of the inbound webhook.
  customerEmail: optionalText(320).pipe(
    z.email({ pattern: z.regexes.html5Email, error: 'Enter a valid email address.' }).nullable(),
  ),
  customerPhone: optionalText(40),
  serviceType: z.enum(service_type, 'Choose a service.'),
  source: z.enum(inquiry_source, 'Choose a source.'),
  message: requiredText(5000, 'the message'),
});

export const updateStatusSchema = z.object({
  id: inquiryIdSchema,
  status: z.enum(inquiry_status, 'Choose a status.'),
  updatedAt: version,
});

export const deleteInquirySchema = z.object({ id: inquiryIdSchema });

export const createJobSchema = z.object({
  inquiryId: inquiryIdSchema,
  title: requiredText(200, 'a title'),
  address: requiredText(500, 'the address'),
});

/** The status search param of the list: anything else means no filter. */
export const statusFilterSchema = z.enum(inquiry_status).optional().catch(undefined);
