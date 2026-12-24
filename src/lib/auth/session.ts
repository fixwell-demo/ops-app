import type { SupabaseClient } from '@supabase/supabase-js';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import type { Database } from '@/lib/database.types';
import { supabaseConfig } from '@/lib/env';
import { AuthUnavailableError, isAuthUnavailable, refreshFailed } from '@/lib/supabase/auth-fetch';
import { createClient } from '@/lib/supabase/server';

export type Role = Database['public']['Enums']['member_role'];
export type SessionContext = {
  userId: string;
  companyId: string;
  companyName: string;
  role: Role;
  displayName: string;
};

export class ForbiddenError extends Error {
  constructor() {
    super('Not allowed');
    this.name = 'ForbiddenError';
  }
}

/**
 * The lookup behind getSessionContext, for callers that already hold a client. Throws
 * `AuthUnavailableError` when the auth service gave no answer, which is not "signed out".
 */
export async function loadSessionContext(
  supabase: SupabaseClient<Database>,
): Promise<SessionContext | null> {
  // getClaims() verifies the token; nothing else about the caller is taken from the cookie.
  const { data: auth, error: authError } = await supabase.auth.getClaims();
  const userId = auth?.claims.sub;
  if (!userId) {
    if (refreshFailed(supabase) || isAuthUnavailable(authError)) throw new AuthUnavailableError();
    return null;
  }

  // Members can read their whole team, so the filter on the user is needed.
  const { data, error } = await supabase
    .from('memberships')
    .select('company_id, role, display_name, companies(name)')
    .eq('user_id', userId)
    .order('created_at', { ascending: true })
    .order('company_id', { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Membership lookup failed: ${error.message}`);
  if (!data?.companies) return null;

  return {
    userId,
    companyId: data.company_id,
    companyName: data.companies.name,
    role: data.role,
    displayName: data.display_name,
  };
}

/** Null without a verified user who belongs to a company. Looked up once per request. */
export const getSessionContext = cache(async (): Promise<SessionContext | null> =>
  supabaseConfig() ? loadSessionContext(await createClient()) : null,
);

export async function requireSession(): Promise<SessionContext> {
  const session = await getSessionContext();
  if (!session) redirect('/login');
  return session;
}

/**
 * For server actions, which are reachable without rendering any page. Only for them: it may
 * refresh the session and write the cookie.
 */
export async function requireRole(allowed: readonly Role[]): Promise<SessionContext> {
  if (!supabaseConfig()) throw new ForbiddenError();
  const session = await loadSessionContext(await createClient({ canPersist: true }));
  if (!session || !allowed.includes(session.role)) throw new ForbiddenError();
  return session;
}
