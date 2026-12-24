import type { FileContentType } from './types';

/** Leading bytes of each type; null stands for a byte that may be anything. */
const SIGNATURES: [FileContentType, (number | null)[]][] = [
  ['image/jpeg', [0xff, 0xd8, 0xff]],
  ['image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  // "RIFF", four bytes of length, "WEBP".
  ['image/webp', [0x52, 0x49, 0x46, 0x46, null, null, null, null, 0x57, 0x45, 0x42, 0x50]],
  // "%PDF-"
  ['application/pdf', [0x25, 0x50, 0x44, 0x46, 0x2d]],
];

/** The type of a file by what it starts with: its name and declared type say nothing. */
export function sniffType(bytes: Uint8Array): FileContentType | null {
  const match = SIGNATURES.find(([, signature]) =>
    signature.every((byte, i) => i < bytes.length && (byte === null || bytes[i] === byte)),
  );
  return match?.[0] ?? null;
}
