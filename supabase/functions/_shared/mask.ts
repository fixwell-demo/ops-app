/** What the delivery log may keep of a person. */
const HIDDEN = '***';
// The log entry has a size limit in the database.
const MAX_WORDS = 5;

const first = (text: string) => [...text][0] ?? '';

export function maskName(name: string): string {
  const words = name.split(/\s+/).filter(Boolean).slice(0, MAX_WORDS);
  return words.map((word) => first(word) + HIDDEN).join(' ') || HIDDEN;
}

/** The domain is masked too: a family's own domain would give the surname back. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 0 || at === email.length - 1) return HIDDEN;
  const domain = email.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  const suffix = dot < 0 ? '' : domain.slice(dot);
  return `${first(email.slice(0, at))}${HIDDEN}@${first(domain)}${HIDDEN}${suffix}`;
}

export function maskPhone(phone: string | null): string | null {
  if (phone === null) return null;
  const digits = phone.replace(/\D/g, '');
  return digits.length < 2 ? HIDDEN : HIDDEN + digits.slice(-2);
}
