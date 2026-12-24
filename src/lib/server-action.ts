import { z } from 'zod';
import type { ActionResult } from '@/lib/action-result';
import { rolesWith, type Action } from '@/lib/auth/permissions';
import { ForbiddenError, requireRole, type SessionContext } from '@/lib/auth/session';

export const NOT_ALLOWED: ActionResult = { ok: false, error: 'Not allowed.' };
export const NOT_FOUND: ActionResult = { ok: false, error: 'Not found.' };
export const FAILED: ActionResult = {
  ok: false,
  error: 'Something went wrong. Please try again.',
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
