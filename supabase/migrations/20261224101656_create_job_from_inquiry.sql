-- Turning an inquiry into a job writes two rows. Doing both in one function call makes it one
-- transaction: either the job exists and the inquiry is "converted", or neither happened.
--
-- Security invoker: the caller's grants and row-level security decide what can be read and
-- written. Returns the id of the new job, or null when the caller cannot reach the inquiry.
--
-- Rollback (migrations are forward only):
--   drop function public.create_job_from_inquiry(uuid, text, text, timestamptz);

create function public.create_job_from_inquiry(
  p_inquiry_id uuid,
  p_title text,
  p_address text,
  p_scheduled_for timestamptz default null
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  source_inquiry public.inquiries;
  new_job_id uuid;
begin
  -- The row lock makes concurrent calls for the same inquiry take turns: the second one reads
  -- the status the first one left and is refused.
  select i.* into source_inquiry
  from public.inquiries i
  where i.id = p_inquiry_id
  for update;

  if not found then
    return null;
  end if;

  if source_inquiry.status not in ('new', 'in_review') then
    raise exception 'inquiry is already converted or closed' using errcode = '23514';
  end if;

  insert into public.jobs
    (company_id, inquiry_id, title, service_type, status, address, scheduled_for)
  values
    (source_inquiry.company_id, source_inquiry.id, p_title, source_inquiry.service_type,
     'scheduled', p_address, p_scheduled_for)
  returning id into new_job_id;

  update public.inquiries
  set status = 'converted'
  where id = source_inquiry.id;

  return new_job_id;
end
$$;

revoke all on function public.create_job_from_inquiry(uuid, text, text, timestamptz)
  from public, anon;
grant execute on function public.create_job_from_inquiry(uuid, text, text, timestamptz)
  to authenticated, service_role;
