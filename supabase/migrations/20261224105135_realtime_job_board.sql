-- Live job board: every write on jobs broadcasts a signal on a private Realtime topic of its
-- company, and row-level security on realtime.messages decides who may listen. The signal names
-- the job, the operation and the status, never the row, so a listener reads the job itself under
-- the policies of public.jobs.
--
-- Rollback (migrations are forward only):
--   drop policy "Office staff can receive the job changes of their company" on realtime.messages;
--   drop trigger jobs_broadcast_change on public.jobs;
--   drop function private.broadcast_job_change(), private.realtime_company_id(text);

-- The company of a topic 'company:<uuid>:jobs', null for any other text. The pattern admits
-- only the lower-case form of a uuid, the one the trigger sends, so the cast cannot fail.
create function private.realtime_company_id(topic text)
returns uuid
language sql
immutable
security definer
set search_path = ''
as $$
  select substring(topic from
    '^company:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):jobs$')::uuid
$$;

-- Security definer: the writer holds no right to send, only this function does.
-- There is no exception handler: realtime.send turns every failure to store a message (such as
-- a missing partition of the day) into a warning, so it cannot fail the write on the job.
create function private.broadcast_job_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  job public.jobs;
begin
  if tg_op = 'DELETE' then
    job := old;
  else
    job := new;
  end if;

  perform realtime.send(
    jsonb_build_object(
      'job_id', job.id,
      'op', tg_op,
      'status', case when tg_op <> 'DELETE' then job.status end),
    'job_changed',
    'company:' || job.company_id || ':jobs',
    true);
  return null;
end
$$;

create trigger jobs_broadcast_change
  after insert or update or delete on public.jobs
  for each row execute function private.broadcast_job_change();

revoke all on function private.realtime_company_id(text), private.broadcast_job_change()
  from public, anon, authenticated;
grant execute on function private.realtime_company_id(text) to authenticated;

-- realtime.topic() is the channel the subscriber is joining. The row must be on that topic too:
-- without it, joining one's own topic would open the stored messages of every company.
-- There is no insert policy, so no client can send.
create policy "Office staff can receive the job changes of their company"
  on realtime.messages for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and realtime.messages.topic = (select realtime.topic())
    and private.realtime_company_id((select realtime.topic())) in (
      select private.company_ids_with_role(
        array['admin', 'manager', 'dispatcher']::public.member_role[]))
  );
