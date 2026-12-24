import { z } from 'zod';

// The bounds are the checks of the database.
export const FINAL_BODY_MAX = 4000;
export const NOTE_MAX = 1000;
const EMAIL_MAX = 320;

/** The database counts characters; `length` counts UTF-16 units. */
export const characters = (value: string) => [...value].length;

/** Browsers send line breaks as two characters; they count as one. */
const normalise = (value: string) => value.replaceAll('\r\n', '\n').trim();

const textUpTo = (max: number) =>
  z
    .string()
    .transform(normalise)
    .refine((value) => characters(value) <= max, `Use at most ${max} characters.`);

export const draftIdSchema = z.uuid();

export const approveSchema = z.object({
  id: draftIdSchema,
  // Left blank, the draft is queued as written.
  finalBody: textUpTo(FINAL_BODY_MAX),
  note: textUpTo(NOTE_MAX)
    .optional()
    .transform((value) => value || undefined),
  // The address the approver was shown; the database refuses if it is no longer the inquiry's.
  expectedToEmail: z
    .string()
    .trim()
    .min(1)
    .refine((value) => characters(value) <= EMAIL_MAX),
});

export const rejectSchema = z.object({
  id: draftIdSchema,
  note: z.preprocess(
    (value) => value ?? '',
    textUpTo(NOTE_MAX).refine((value) => value !== '', 'Enter why the draft is rejected.'),
  ),
});

/** Undefined for a draft that was not edited, so that the database records the draft itself. */
export function finalTextToSend(finalBody: string, draft: string): string | undefined {
  const edited = normalise(finalBody);
  return edited === '' || edited === normalise(draft) ? undefined : edited;
}

/** The view search param of the queue: anything else means the pending drafts. */
export const viewSchema = z.enum(['pending', 'decided']).catch('pending');
