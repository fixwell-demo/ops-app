// Only ever used to resolve against; never visited.
const BASE = 'http://same-origin.invalid';
// Browsers drop tabs and newlines from URLs and read "\" as "/".
const FORBIDDEN = /[\u0000-\u001f\u007f-\u009f\\]/;
const DOUBLE_SLASH = /^\/(\/|%2f|%5c)/i;

/**
 * The `next` parameter, if it is a path on this origin; otherwise the fallback. The path comes
 * back normalised and percent-encoded, so that it can be sent in a header.
 */
export function safeNextPath(value: unknown, fallback: string): string {
  if (typeof value !== 'string' || !value.startsWith('/') || FORBIDDEN.test(value)) {
    return fallback;
  }
  if (DOUBLE_SLASH.test(value)) return fallback;

  const url = new URL(value, BASE);
  // Dot segments can collapse into a leading "//", so the parsed path is checked too.
  if (url.origin !== BASE || DOUBLE_SLASH.test(url.pathname)) return fallback;
  return `${url.pathname}${url.search}${url.hash}`;
}
