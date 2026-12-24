export type Config =
  | {
      ok: true;
      secret: string;
      companySlug: string;
      supabaseUrl: string;
      serviceKey: string;
      clientIpHeader: string | undefined;
    }
  | { ok: false; missing: string };

/** `SUPABASE_SECRET_KEYS` is a JSON object of named keys; the project's is "default". */
function secretKey(keys: string | undefined): string | undefined {
  try {
    const value: unknown = (JSON.parse(keys ?? '') as { default?: unknown } | null)?.default;
    return typeof value === 'string' && value !== '' ? value : undefined;
  } catch {
    return undefined;
  }
}

export function readConfig(get: (name: string) => string | undefined): Config {
  const secret = get('INBOUND_HMAC_SECRET');
  if (!secret) return { ok: false, missing: 'INBOUND_HMAC_SECRET' };
  const companySlug = get('INBOUND_COMPANY_SLUG');
  if (!companySlug) return { ok: false, missing: 'INBOUND_COMPANY_SLUG' };
  const supabaseUrl = get('SUPABASE_URL');
  if (!supabaseUrl) return { ok: false, missing: 'SUPABASE_URL' };
  const serviceKey =
    secretKey(get('SUPABASE_SECRET_KEYS')) || get('SUPABASE_SERVICE_ROLE_KEY') || undefined;
  if (!serviceKey) return { ok: false, missing: 'SUPABASE_SECRET_KEYS' };
  const clientIpHeader = get('CLIENT_IP_HEADER') || undefined;
  return { ok: true, secret, companySlug, supabaseUrl, serviceKey, clientIpHeader };
}
