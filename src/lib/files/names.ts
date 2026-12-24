// The name a file came with is kept as text to show and to download under. It is never part
// of a stored path.
import { FILE_TYPES, isFileContentType, type FileContentType } from './types';

const MAX_CHARACTERS = 200;
const FALLBACK = 'file';
// Control characters, and the marks that reverse the reading order ("gnp.exe" shown as
// "exe.png").
const UNPRINTABLE = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu;

export function cleanFileName(name: unknown): string {
  if (typeof name !== 'string') return FALLBACK;
  const last = name.split(/[/\\]/).at(-1) ?? '';
  const cleaned = last
    // A lone surrogate would be refused by the database.
    .toWellFormed()
    .replace(/\s+/g, ' ')
    .replace(UNPRINTABLE, '')
    .replace(/ {2,}/g, ' ')
    .trim();
  if (cleaned === '' || cleaned === '.' || cleaned === '..') return FALLBACK;

  // By code points, which is how the database counts.
  const characters = [...cleaned];
  if (characters.length <= MAX_CHARACTERS) return cleaned;
  const extension = [...(/\.[^.]{1,10}$/.exec(cleaned)?.[0] ?? '')];
  return [...characters.slice(0, MAX_CHARACTERS - extension.length), ...extension].join('');
}

/** What reads as an extension: a last dot and up to ten ASCII letters or digits. */
const EXTENSION = /\.[a-z0-9]{1,10}$/i;

/** The name without any extension, nor the dots and spaces that could hide one. */
function baseName(name: string): string {
  let rest = name;
  let previous;
  do {
    previous = rest;
    rest = rest.replace(/[. ]+$/, '').replace(EXTENSION, '');
  } while (rest !== previous);
  // A leading dot would hide the saved file.
  return rest.replace(/^[. ]+/, '');
}

/**
 * The name a file is listed and saved under: whatever endings it came with, it ends in the
 * one of its type, so that a PDF cannot be saved as `.html` nor a picture as `.exe`.
 */
export function downloadName(originalName: string, contentType: FileContentType): string {
  const extension = `.${FILE_TYPES[contentType].extension}`;
  const room = MAX_CHARACTERS - extension.length;
  let base = baseName(cleanFileName(originalName));
  // Cutting can leave a new ending behind, so it goes through the same again.
  if ([...base].length > room) base = baseName([...base].slice(0, room).join(''));
  return `${base || FALLBACK}${extension}`;
}

/** For a stored row, which may have been written without the app: nothing in it is trusted. */
export function shownName(originalName: string, contentType: string): string {
  return isFileContentType(contentType)
    ? downloadName(originalName, contentType)
    : cleanFileName(originalName);
}
