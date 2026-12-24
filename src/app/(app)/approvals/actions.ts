'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { ActionResult } from '@/lib/action-result';
import type { SessionContext } from '@/lib/auth/session';
import type { Database } from '@/lib/database.types';
import { authorize, failed, invalid, NOT_ALLOWED, NOT_FOUND, parseForm } from '@/lib/server-action';
import { createClient } from '@/lib/supabase/server';
import { approveSchema, finalTextToSend, rejectSchema } from './schemas';

type DecideArgs = Database['public']['Functions']['decide_reply_draft']['Args'];
type Client = Awaited<ReturnType<typeof createClient>>;

/**
 * The function's refusals and the length checks of the table share a code; only the message
 * tells them apart.
 */
function refused(message: string): ActionResult | null {
  if (message === 'draft is already decided') {
    return { ok: false, error: 'This draft was already decided.' };
  }
  if (message === 'inquiry has no email address') {
    return { ok: false, error: 'This inquiry has no email address.' };
  }
  if (message === 'a rejection needs a note') {
    return invalid({ note: ['Enter why the draft is rejected.'] });
  }
  if (message === 'recipient changed') {
    return {
      ok: false,
      error:
        "The customer's email address changed while you were reviewing. Check the new address and approve again.",
    };
  }
  if (message.includes('"reply_drafts_final_body_check"')) {
    return invalid({ finalBody: ['Use between 1 and 4000 characters.'] });
  }
  if (message.includes('"reply_drafts_decision_note_check"')) {
    return invalid({ note: ['Use at most 1000 characters.'] });
  }
  return null;
}

/** The draft within the company of the session. Its text never changes once written. */
function readDraft(supabase: Client, session: SessionContext, id: string) {
  return supabase
    .from('reply_drafts')
    .select('inquiry_id, body')
    .eq('id', id)
    .eq('company_id', session.companyId)
    .maybeSingle();
}

async function decide(supabase: Client, inquiryId: string, args: DecideArgs) {
  const { data, error } = await supabase.rpc('decide_reply_draft', args);
  if (error) {
    // Show the new address before the approver tries again.
    if (error.message === 'recipient changed') revalidatePath(`/approvals/${args.p_draft_id}`);
    const answer = error.code === '23514' ? refused(error.message) : null;
    return answer ?? failed('Deciding a draft', error);
  }
  // The generated type says a status; the function returns null for a draft it will not show.
  if ((data as string | null) === null) return NOT_FOUND;

  revalidatePath('/approvals');
  revalidatePath(`/approvals/${args.p_draft_id}`);
  revalidatePath(`/inquiries/${inquiryId}`);
  redirect('/approvals');
}

export async function approveDraft(
  _previous: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const input = parseForm(approveSchema, formData);
  if ('failure' in input) return input.failure;
  const session = await authorize('draft:decide');
  if (!session) return NOT_ALLOWED;

  const supabase = await createClient({ canPersist: true });
  const draft = await readDraft(supabase, session, input.data.id);
  if (draft.error) return failed('Reading a draft', draft.error);
  if (!draft.data) return NOT_FOUND;

  return decide(supabase, draft.data.inquiry_id, {
    p_draft_id: input.data.id,
    p_decision: 'approved',
    p_final_body: finalTextToSend(input.data.finalBody, draft.data.body),
    p_decision_note: input.data.note,
    p_expected_to_email: input.data.expectedToEmail,
  });
}

export async function rejectDraft(
  _previous: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const input = parseForm(rejectSchema, formData);
  if ('failure' in input) return input.failure;
  const session = await authorize('draft:decide');
  if (!session) return NOT_ALLOWED;

  const supabase = await createClient({ canPersist: true });
  const draft = await readDraft(supabase, session, input.data.id);
  if (draft.error) return failed('Reading a draft', draft.error);
  if (!draft.data) return NOT_FOUND;

  return decide(supabase, draft.data.inquiry_id, {
    p_draft_id: input.data.id,
    p_decision: 'rejected',
    p_decision_note: input.data.note,
  });
}
