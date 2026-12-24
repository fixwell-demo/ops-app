import { secretKey } from '../_shared/secret-key.ts';

export type Config =
  | {
      ok: true;
      /** Stripe gives each endpoint a secret of its own: the account's and the Connect one. */
      secrets: string[];
      supabaseUrl: string;
      serviceKey: string;
      clientIpHeader: string | undefined;
      /** Where outbound events go. Without both, none are claimed. */
      receiverUrl: string | undefined;
      receiverSecret: string | undefined;
    }
  | { ok: false; missing: string };

export function readConfig(get: (name: string) => string | undefined): Config {
  const secret = get('STRIPE_WEBHOOK_SECRET');
  if (!secret) return { ok: false, missing: 'STRIPE_WEBHOOK_SECRET' };
  const supabaseUrl = get('SUPABASE_URL');
  if (!supabaseUrl) return { ok: false, missing: 'SUPABASE_URL' };
  const serviceKey =
    secretKey(get('SUPABASE_SECRET_KEYS')) || get('SUPABASE_SERVICE_ROLE_KEY') || undefined;
  if (!serviceKey) return { ok: false, missing: 'SUPABASE_SECRET_KEYS' };
  const connectSecret = get('STRIPE_CONNECT_WEBHOOK_SECRET');
  return {
    ok: true,
    secrets: connectSecret ? [secret, connectSecret] : [secret],
    supabaseUrl,
    serviceKey,
    clientIpHeader: get('CLIENT_IP_HEADER') || undefined,
    receiverUrl: get('AUTOMATION_WEBHOOK_URL') || undefined,
    receiverSecret: get('OUTBOUND_HMAC_SECRET') || undefined,
  };
}
