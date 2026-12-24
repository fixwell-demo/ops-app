// The deposits and their functions, as the database has them after the contract change that
// removed every Stripe id a caller could supply. src/lib/database.types.ts still describes the
// functions before it: the casts in this file go when the types are regenerated.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/database.types';

export type DepositStatus = Database['public']['Enums']['deposit_status'] | 'refunded';

export type DepositRow = {
  id: string;
  job_id: string;
  subcontractor_id: string;
  amount_minor: number;
  fee_minor: number;
  currency: string;
  status: DepositStatus;
  /** Copied from the subcontractor when the deposit was requested. */
  stripe_account_id: string;
  returned_at: string | null;
  created_at: string;
};

type Client = SupabaseClient<Database>;
type Answer<T> = { data: T | null; error: { code: string; message: string } | null };

type Functions = {
  request_deposit: {
    args: { p_job_id: string; p_subcontractor_id: string; p_amount_minor: number };
    returns: string;
  };
  expire_deposit: { args: { p_deposit_id: string }; returns: boolean };
  /** The payout epoch, or null when nothing was reserved. */
  release_deposit: { args: { p_deposit_id: string }; returns: number };
};

export function depositRpc<Name extends keyof Functions>(
  supabase: Client,
  name: Name,
  args: Functions[Name]['args'],
): PromiseLike<Answer<Functions[Name]['returns']>> {
  const rpc = supabase.rpc as unknown as (
    this: Client,
    name: Name,
    args: Functions[Name]['args'],
  ) => PromiseLike<Answer<Functions[Name]['returns']>>;
  return rpc.call(supabase, name, args);
}

/** A deposit of the company; row-level security decides who sees it at all. */
export async function readDeposit(
  supabase: Client,
  companyId: string,
  id: string,
): Promise<Answer<DepositRow>> {
  const { data, error } = await supabase
    .from('deposits')
    .select('*')
    .eq('id', id)
    .eq('company_id', companyId)
    .maybeSingle();
  return { data: data as DepositRow | null, error };
}

/** Every deposit of a job, newest first. */
export async function readJobDeposits(
  supabase: Client,
  companyId: string,
  jobId: string,
): Promise<Answer<DepositRow[]>> {
  const { data, error } = await supabase
    .from('deposits')
    .select('*')
    .eq('job_id', jobId)
    .eq('company_id', companyId)
    .order('created_at', { ascending: false });
  return { data: data as DepositRow[] | null, error };
}
