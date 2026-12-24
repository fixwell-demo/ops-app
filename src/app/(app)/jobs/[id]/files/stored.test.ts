import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COMPANY_ID, fakeSupabase } from '@/test/fake-supabase';
import { unfinishedIds } from './stored';

const JOB = 'job-1';
const files = [
  { id: 'kept', object_path: `${COMPANY_ID}/${JOB}/kept.png` },
  { id: 'lost', object_path: `${COMPANY_ID}/${JOB}/lost.pdf` },
];

let supabase: ReturnType<typeof fakeSupabase>;
beforeEach(() => {
  supabase = fakeSupabase('manager');
});

describe('unfinishedIds', () => {
  const find = () => unfinishedIds(supabase.client, COMPANY_ID, JOB, files);

  it('names the rows without an object, from one listing of the job', async () => {
    supabase.respondStorage('list', { data: [{ name: 'kept.png' }] });

    expect(await find()).toEqual(new Set(['lost']));
    expect(supabase.storageCalls).toEqual([
      { bucket: 'job-files', method: 'list', args: [`${COMPANY_ID}/${JOB}`] },
    ]);
  });

  it('calls none unfinished when the listing fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    supabase.respondStorage('list', { error: { statusCode: '500', message: 'down' } });

    expect(await find()).toEqual(new Set());
  });

  it('does not ask when there are no rows', async () => {
    expect(await unfinishedIds(supabase.client, COMPANY_ID, JOB, [])).toEqual(new Set());
    expect(supabase.storageCalls).toEqual([]);
  });
});
