import { createBrowserClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/database.types';
import type { SupabaseConfig } from '@/lib/env';

/**
 * For client components, with the settings their server component passed down.
 * Row-level security applies to everything it does.
 */
export function createClient({ url, publishableKey }: SupabaseConfig): SupabaseClient<Database> {
  return createBrowserClient<Database>(url, publishableKey);
}
