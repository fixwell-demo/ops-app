import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { ActionResult } from '@/lib/action-result';
import { rolesWith, type Action } from '@/lib/auth/permissions';
import type { Database } from '@/lib/database.types';
import { ForbiddenError, requireRole, type SessionContext } from '@/lib/auth/session';

export const NOT_ALLOWED: ActionResult = { ok: false, error: 'Not allowed.' };
export const NOT_FOUND: ActionResult = { ok: false, error: 'Not found.' };
export const FAILED: ActionResult = {
  ok: false,
  error: 'Something went wrong. Please try again.',
};

/** The database holds a company to a number of inquiries and of jobs (P0009). */
export const DEMO_LIMIT = 'P0009';
export const AT_DEMO_LIMIT: ActionResult = {
  ok: false,
  error: 'This demo company has reached its limit. It is cleared with the nightly reset.',
};

export function invalid(fieldErrors: Record<string, string[] | undefined>): ActionResult {
  return {
    ok: false,
    error: 'Check the highlighted fields.',
    fieldErrors: fieldErrors as Record<string, string[]>,
  };
}

export function parseForm<T>(
  schema: z.ZodType<T>,
  formData: FormData,
): { data: T } | { failure: ActionResult } {
  const parsed = schema.safeParse(Object.fromEntries(formData));
  if (parsed.success) return { data: parsed.data };
  return { failure: invalid(z.flattenError(parsed.error).fieldErrors) };
}

/** The caller's session if their role may do this, otherwise null. */
export async function authorize(action: Action): Promise<SessionContext | null> {
  try {
    return await requireRole(rolesWith(action));
  } catch (error) {
    if (error instanceof ForbiddenError) return null;
    throw error;
  }
}

/** Logs the code only: database messages can quote what the user typed. */
export function failed(what: string, error: { code?: string } | null): ActionResult {
  console.error(`${what} failed:`, error?.code ?? 'unknown error');
  return FAILED;
}

const RECORDS = { jobs: 'job', inquiries: 'inquiry' } as const;

export function changed(table: keyof typeof RECORDS): ActionResult {
  return {
    ok: false,
    error: `This ${RECORDS[table]} changed while you were editing. Reload the page and try again.`,
  };
}

/**
 * The answer for an update, filtered on the version it was made from, that matched no row:
 * either the row is no longer there for this caller, or somebody else has written it since.
 */
export async function nothingUpdated(
  supabase: SupabaseClient<Database>,
  table: keyof typeof RECORDS,
  row: { id: string; companyId: string; version: string },
): Promise<ActionResult> {
  const { data, error } = await supabase
    .from(table)
    .select('updated_at')
    .eq('id', row.id)
    .eq('company_id', row.companyId)
    .maybeSingle();
  if (error) return failed('Reading a changed record', error);
  return data && data.updated_at !== row.version ? changed(table) : NOT_FOUND;
}
