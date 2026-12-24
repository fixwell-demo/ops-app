/** `SUPABASE_SECRET_KEYS` is a JSON object of named keys; the project's is "default". */
export function secretKey(keys: string | undefined): string | undefined {
  try {
    const value: unknown = (JSON.parse(keys ?? '') as { default?: unknown } | null)?.default;
    return typeof value === 'string' && value !== '' ? value : undefined;
  } catch {
    return undefined;
  }
}
