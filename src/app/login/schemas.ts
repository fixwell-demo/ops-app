import { z } from 'zod';

export const loginSchema = z.object({
  email: z
    .string()
    .trim()
    .pipe(z.email('Enter your email address.').max(320, 'Enter your email address.')),
  password: z
    .string('Enter your password.')
    .min(1, 'Enter your password.')
    .max(200, 'That password is too long.'),
});

/** The `next` parameter: repeated, overlong or missing means none. safeNextPath vets the value. */
export const nextParamSchema = z.string().max(2000).optional().catch(undefined);
