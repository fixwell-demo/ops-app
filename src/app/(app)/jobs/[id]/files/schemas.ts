import { z } from 'zod';
import { jobIdSchema } from '../../schemas';

// A file input left empty is sent as a file without a name or a byte.
const chosenFile = z
  .instanceof(File, { error: 'Choose a file.' })
  .refine((file) => file.name !== '' || file.size > 0, 'Choose a file.');

export const uploadSchema = z.object({
  jobId: jobIdSchema,
  file: z.tuple([chosenFile], 'Choose one file.').transform(([file]) => file),
});

export const fileIdSchema = z.object({ id: z.uuid() });
