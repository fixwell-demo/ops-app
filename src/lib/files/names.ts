// The name a file came with is kept as text to show and to download under. It is never part
// of a stored path.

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
