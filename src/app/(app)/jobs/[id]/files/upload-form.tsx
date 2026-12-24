'use client';

import { useState, type ChangeEvent, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { FormMessage } from '@/components/ui/form-message';
import { useFormAction } from '@/components/ui/use-form-action';
import { FILE_TYPES, MAX_FILE_BYTES, TOO_LARGE } from '@/lib/files/types';
import { uploadJobFile } from './actions';

export function UploadForm({ jobId, fileCount }: { jobId: string; fileCount: number }) {
  const { failure, saved, pending, formProps } = useFormAction(uploadJobFile);
  // Far over the limit the server refuses the whole request, which no form can show: the
  // size is therefore looked at here too.
  // Held with the count of files, so that it goes when the input is replaced.
  const [tooLargeAt, setTooLargeAt] = useState<number>();
  const tooLarge = tooLargeAt === fileCount;

  function onChange(event: ChangeEvent<HTMLInputElement>) {
    const size = event.target.files?.[0]?.size ?? 0;
    setTooLargeAt(size > MAX_FILE_BYTES ? fileCount : undefined);
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    if (tooLarge) event.preventDefault();
    else formProps.onSubmit(event);
  }

  const error = tooLarge ? TOO_LARGE : failure?.error;

  return (
    <form {...formProps} onSubmit={onSubmit} className="space-y-3">
      <input type="hidden" name="jobId" value={jobId} />
      {/* A new input after each change of the list, so that a sent file is not offered again. */}
      <Field
        key={fileCount}
        label="Add a file"
        name="file"
        type="file"
        accept={Object.keys(FILE_TYPES).join(',')}
        hint="JPEG, PNG, WebP or PDF, up to 5 MB"
        error={failure?.fieldErrors?.file}
        onChange={onChange}
      />
      <FormMessage error={error} saved={saved} />
      <Button type="submit" variant="secondary" disabled={pending} className="w-full sm:w-auto">
        {pending ? 'Uploading…' : 'Upload'}
      </Button>
    </form>
  );
}
