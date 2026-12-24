// Reading the deposits of the company. They are changed only by the database's functions.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/database.types';

export type DepositStatus = Database['public']['Enums']['deposit_status'];

export type DepositRow = Pick<
  Database['public']['Tables']['deposits']['Row'],
  | 'id'
  | 'job_id'
  | 'subcontractor_id'
  | 'amount_minor'
  | 'fee_minor'
  | 'currency'
  | 'status'
  // Copied from the subcontractor when the deposit was requested.
  | 'stripe_account_id'
  | 'stripe_payment_intent_id'
  | 'released_at'
  | 'returned_at'
  | 'refunded_at'
  | 'created_at'
>;

type Client = SupabaseClient<Database>;

/** A deposit of the company; row-level security decides who sees it at all. */
export function readDeposit(supabase: Client, companyId: string, id: string) {
  return supabase
    .from('deposits')
    .select('*')
    .eq('id', id)
    .eq('company_id', companyId)
    .maybeSingle();
}

/** Every deposit of a job, newest first. */
export function readJobDeposits(supabase: Client, companyId: string, jobId: string) {
  return supabase
    .from('deposits')
    .select('*')
    .eq('job_id', jobId)
    .eq('company_id', companyId)
    .order('created_at', { ascending: false });
}
