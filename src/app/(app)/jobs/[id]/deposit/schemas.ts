import { z } from 'zod';
import { isAllowedAmount, parseAmount } from '@/lib/stripe/deposits';
import { jobIdSchema } from '../../schemas';

export const AMOUNT_ERROR = 'Enter an amount from 5.00 to 500.00, with at most two decimals.';

export const requestDepositSchema = z.object({
  jobId: jobIdSchema,
  subcontractorId: z.uuid('Choose a subcontractor.'),
  amount: z.string().transform((text, context) => {
    const minor = parseAmount(text);
    if (minor !== null && isAllowedAmount(minor)) return minor;
    context.addIssue({ code: 'custom', message: AMOUNT_ERROR });
    return z.NEVER;
  }),
});

export const depositIdSchema = z.object({ id: z.uuid() });
