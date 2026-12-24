import { Card } from '@/components/ui/card';
import { ConfirmDelete } from '@/components/ui/confirm-delete';
import type { SessionContext } from '@/lib/auth/session';
import type { Database } from '@/lib/database.types';
import { typeLabel } from '@/lib/files/types';
import { formatDateTime, formatFileSize } from '@/lib/format';
import { deleteJobFile } from './actions';
import { OpenFile } from './open-file';
import { mayDeleteFile } from './rules';
import { UploadForm } from './upload-form';

type Tables = Database['public']['Tables'];

export type JobFile = Pick<
  Tables['job_files']['Row'],
  'id' | 'original_name' | 'content_type' | 'size_bytes' | 'uploaded_by' | 'created_at'
>;

type AttachmentsProps = {
  job: Pick<Tables['jobs']['Row'], 'id' | 'status'>;
  files: JobFile[];
  team: { user_id: string; display_name: string }[];
  session: SessionContext;
};

export function Attachments({ job, files, team, session }: AttachmentsProps) {
  const nameOf = (userId: string) =>
    team.find((member) => member.user_id === userId)?.display_name ?? 'Former member';

  return (
    <Card className="space-y-4">
      <h2 className="text-lg font-semibold">Attachments</h2>
      {files.length === 0 ? (
        <p className="text-slate-600">No files yet.</p>
      ) : (
        <ul className="divide-y divide-slate-200">
          {files.map((file) => (
            <li key={file.id} className="space-y-2 py-3 first:pt-0 last:pb-0">
              <p className="font-semibold break-words">{file.original_name}</p>
              <p className="text-sm text-slate-600">
                {typeLabel(file.content_type)} · {formatFileSize(file.size_bytes)} ·{' '}
                {nameOf(file.uploaded_by)} · {formatDateTime(file.created_at)}
              </p>
              <div className="flex flex-wrap items-start gap-3">
                <OpenFile id={file.id} name={file.original_name} />
                {mayDeleteFile(session, file.uploaded_by, job.status) && (
                  <ConfirmDelete
                    action={deleteJobFile}
                    id={file.id}
                    label="Delete file"
                    warning="The file is removed for good."
                  />
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {job.status !== 'cancelled' && <UploadForm jobId={job.id} fileCount={files.length} />}
    </Card>
  );
}
