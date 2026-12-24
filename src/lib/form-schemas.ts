import { z } from 'zod';

// Building blocks for form input. The bounds are the checks of the database.

/** Browsers send line breaks as two characters; they count as one. */
const clean = z.string().transform((value) => value.replaceAll('\r\n', '\n').trim());

const absentAsEmpty = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => value ?? '', schema);

export const requiredText = (max: number, what: string) =>
  absentAsEmpty(
    clean.pipe(z.string().min(1, `Enter ${what}.`).max(max, `Use at most ${max} characters.`)),
  );

/** May be left empty. */
export const text = (max: number) =>
  absentAsEmpty(clean.pipe(z.string().max(max, `Use at most ${max} characters.`)));

/** May be left empty, and is stored as null then. */
export const optionalText = (max: number) => text(max).transform((value) => value || null);

/**
 * The `updated_at` of the record a form was filled from. The string is passed on as it came:
 * parsing it would lose the database's microseconds.
 */
export const version = z.iso.datetime({ offset: true, error: 'Reload the page and try again.' });
