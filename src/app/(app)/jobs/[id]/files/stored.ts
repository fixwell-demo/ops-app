import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/database.types';
import { FILE_BUCKET } from '@/lib/files/types';
import { failed } from '@/lib/server-action';

/**
 * The rows whose object is not stored, from one listing of the job's folder. When the listing
 * fails none is called unfinished: that only hides a button the database would have honoured.
 */
export async function unfinishedIds(
  supabase: SupabaseClient<Database>,
  companyId: string,
  jobId: string,
  files: { id: string; object_path: string }[],
): Promise<Set<string>> {
  if (files.length === 0) return new Set();
  const { data, error } = await supabase.storage.from(FILE_BUCKET).list(`${companyId}/${jobId}`);
  if (error) {
    failed('Listing the files of a job', { code: error.statusCode });
    return new Set();
  }
  const stored = new Set(data.map((object) => object.name));
  return new Set(
    files
      .filter((file) => !stored.has(file.object_path.slice(file.object_path.lastIndexOf('/') + 1)))
      .map((file) => file.id),
  );
}
