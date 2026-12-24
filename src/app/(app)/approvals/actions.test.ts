import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '@/lib/auth/session';
import { createClient } from '@/lib/supabase/server';
import { COMPANY_ID, fakeSupabase, formData } from '@/test/fake-supabase';
import { approveDraft, rejectDraft } from './actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

const ID = '11111111-3333-4000-8000-000000000001';
const INQUIRY_ID = '11111111-1111-4000-8000-000000000001';
const BODY = 'Hello Avery,\nwe can visit on Friday.';
const NOT_ALLOWED = { ok: false, error: 'Not allowed.' };
const NOT_FOUND = { ok: false, error: 'Not found.' };
const FAILED = { ok: false, error: 'Something went wrong. Please try again.' };
const check = (constraint: string) =>
  `new row for relation "reply_drafts" violates check constraint "${constraint}"`;

let supabase: ReturnType<typeof fakeSupabase>;
function signedInAs(role: Role | null) {
  supabase = fakeSupabase(role);
  supabase.respond('reply_drafts.select', { data: { inquiry_id: INQUIRY_ID, body: BODY } });
  supabase.respondRpc('decide_reply_draft', { data: 'approved' });
  vi.mocked(createClient).mockResolvedValue(supabase.client);
}

beforeEach(() => {
  vi.clearAllMocks();
  signedInAs('manager');
});

afterEach(() => {
  vi.restoreAllMocks();
});

const SHOWN = 'Avery.Old@example.com';
const approval = {
  id: ID,
  finalBody: BODY.replaceAll('\n', '\r\n'),
  note: '',
  expectedToEmail: SHOWN,
};
const rejection = { id: ID, note: 'Out of date.' };

describe.each([
  { name: 'approveDraft', action: approveDraft, fields: approval },
  { name: 'rejectDraft', action: rejectDraft, fields: rejection },
])('$name', ({ action, fields }) => {
  const run = () => action(null, formData(fields));

  it.each(['dispatcher', 'technician', null])('refuses %s without deciding', async (role) => {
    signedInAs(role as Role | null);

    expect(await run()).toEqual(NOT_ALLOWED);
    expect(supabase.calls).toEqual([]);
    expect(supabase.queries).toEqual([]);
    expect(redirect).not.toHaveBeenCalled();
  });

  it('reads the draft within the company of the session', async () => {
    await expect(run()).rejects.toThrow('redirect:/approvals');

    expect(supabase.queries).toEqual([
      expect.objectContaining({
        table: 'reply_drafts',
        operation: 'select',
        filters: { id: ID, company_id: COMPANY_ID },
      }),
    ]);
  });

  it.each(['admin', 'manager'] as const)('lets %s decide, then refreshes', async (role) => {
    signedInAs(role);

    await expect(run()).rejects.toThrow('redirect:/approvals');

    expect(supabase.calls).toHaveLength(1);
    expect(vi.mocked(revalidatePath).mock.calls.map(([path]) => path)).toEqual(
      expect.arrayContaining(['/approvals', `/approvals/${ID}`, `/inquiries/${INQUIRY_ID}`]),
    );
  });

  it('answers Not found for a draft the caller cannot see', async () => {
    supabase.respond('reply_drafts.select', { data: null });

    expect(await run()).toEqual(NOT_FOUND);
    expect(supabase.calls).toEqual([]);
  });

  it('answers Not found when the function returns null', async () => {
    supabase.respondRpc('decide_reply_draft', { data: null });

    expect(await run()).toEqual(NOT_FOUND);
    expect(redirect).not.toHaveBeenCalled();
  });

  it.each([
    ['draft is already decided', 'This draft was already decided.'],
    ['inquiry has no email address', 'This inquiry has no email address.'],
  ])('explains "%s"', async (message, error) => {
    supabase.respondRpc('decide_reply_draft', { error: { code: '23514', message } });

    expect(await run()).toEqual({ ok: false, error });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    ['a rejection needs a note', 'note'],
    [check('reply_drafts_final_body_check'), 'finalBody'],
    [check('reply_drafts_decision_note_check'), 'note'],
  ])('puts "%s" on the field %s', async (message, field) => {
    supabase.respondRpc('decide_reply_draft', { error: { code: '23514', message } });

    const result = await run();

    expect(result).toMatchObject({ ok: false, error: 'Check the highlighted fields.' });
    expect(Object.keys((result as { fieldErrors: object }).fieldErrors)).toEqual([field]);
  });

  it.each(['reply_drafts.select', 'rpc'])(
    'logs a failure of %s by its code only',
    async (where) => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const error = { code: 'XX000', message: `row contains ${BODY}` };
      if (where === 'rpc') supabase.respondRpc('decide_reply_draft', { error });
      else supabase.respond('reply_drafts.select', { error });

      expect(await run()).toEqual(FAILED);
      expect(log).toHaveBeenCalled();
      expect(JSON.stringify(log.mock.calls)).not.toContain('Avery');
    },
  );

  it('returns field errors for invalid input without reading or deciding', async () => {
    const result = await action(null, formData({ id: 'x' }));

    expect(result).toMatchObject({ ok: false, error: 'Check the highlighted fields.' });
    expect(supabase.queries).toEqual([]);
    expect(supabase.calls).toEqual([]);
  });
});

describe('approveDraft', () => {
  const call = async (fields: Record<string, string>) => {
    await expect(approveDraft(null, formData(fields))).rejects.toThrow('redirect:/approvals');
    return supabase.calls[0];
  };

  it('sends no text and no note for an untouched draft', async () => {
    expect(await call(approval)).toEqual({
      name: 'decide_reply_draft',
      args: {
        p_draft_id: ID,
        p_decision: 'approved',
        p_final_body: undefined,
        p_decision_note: undefined,
        p_expected_to_email: SHOWN,
      },
    });
  });

  it('takes the address from the form alone, never from the inquiry', async () => {
    await call(approval);

    expect(supabase.queries.map((query) => query.table)).toEqual(['reply_drafts']);
  });

  it('explains a changed address and shows the draft page anew', async () => {
    supabase.respondRpc('decide_reply_draft', {
      error: { code: '23514', message: 'recipient changed' },
    });

    expect(await approveDraft(null, formData(approval))).toEqual({
      ok: false,
      error:
        "The customer's email address changed while you were reviewing. Check the new address and approve again.",
    });
    expect(vi.mocked(revalidatePath).mock.calls).toEqual([[`/approvals/${ID}`]]);
    expect(redirect).not.toHaveBeenCalled();
  });

  it('sends an edited text and the note, with single line breaks', async () => {
    const sent = await call({ ...approval, finalBody: 'Hello,\r\nMonday.', note: 'Moved.' });

    expect(sent.args).toMatchObject({
      p_final_body: 'Hello,\nMonday.',
      p_decision_note: 'Moved.',
    });
  });
});

describe('rejectDraft', () => {
  it('sends the note and no text', async () => {
    await expect(
      rejectDraft(null, formData({ ...rejection, finalBody: 'ignored' })),
    ).rejects.toThrow('redirect:/approvals');

    expect(supabase.calls[0].args).toEqual({
      p_draft_id: ID,
      p_decision: 'rejected',
      p_decision_note: 'Out of date.',
    });
  });
});
