// What may be attached to a job. The bucket, the table and the body limit in next.config.ts
// hold to the same numbers. Read by server and client code alike.

export const FILE_TYPES = {
  'image/jpeg': { extension: 'jpg', label: 'JPEG image' },
  'image/png': { extension: 'png', label: 'PNG image' },
  'image/webp': { extension: 'webp', label: 'WebP image' },
  'application/pdf': { extension: 'pdf', label: 'PDF document' },
} as const;

export type FileContentType = keyof typeof FILE_TYPES;

export const isFileContentType = (value: string): value is FileContentType =>
  Object.hasOwn(FILE_TYPES, value);

export const FILE_BUCKET = 'job-files';

export const typeLabel = (contentType: string): string =>
  Object.entries(FILE_TYPES).find(([type]) => type === contentType)?.[1].label ?? 'File';

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const TOO_LARGE = 'Files can be up to 5 MB.';
