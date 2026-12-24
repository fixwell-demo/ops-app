-- Files of a job (photos, PDFs): the private bucket job-files holds them under
-- '<company_id>/<job_id>/<file_id>.<ext>' and public.job_files lists them. Who can see the job
-- reaches both, nobody else does, and an anonymous visitor gets nothing.
--
-- The order of the writes is fixed by the policies:
--   add:    insert the row, then upload the object (an object needs the row of its uploader);
--   remove: remove the object, then delete the row (the row stays while the object is stored).
-- So every object has a row and a job holds ten of each at most. Deleting a job or a company
-- takes the rows with it, but the database cannot delete stored bytes: those objects match no
-- policy any more and stay until the bucket is emptied through the Storage API, with the
-- service role, by the reset of the demo data.
--
-- A company holds 60 files at most, so that the demo logins cannot fill the storage between two
-- resets. The objects left by a deleted job count too: deleting jobs makes no room.
--
-- The bucket is made here and not in config.toml: "supabase db push" applies migrations to a
-- hosted project, and the buckets of config.toml need a command of their own.
--
-- Rollback (migrations are forward only). Empty and delete the bucket through the Storage API
-- first (emptyBucket, deleteBucket): the storage tables refuse a delete in SQL. Then:
--   drop policy "Who sees a job can read its files" on storage.objects;
--   drop policy "Who may attach can upload the file of their row" on storage.objects;
--   drop policy "Who may remove a file can delete its object" on storage.objects;
--   drop table public.job_files;
--   drop function private.limit_job_files(), private.can_read_job_object(text),
--     private.can_upload_job_object(text), private.can_delete_job_object(text),
--     private.job_file_stored(text), private.may_remove_job_file(uuid, uuid, uuid),
--     private.can_attach_to_job(uuid), private.can_read_job(uuid), private.job_file_path(text);
--   alter table public.jobs drop constraint jobs_company_id_id_key;

-- The bucket. Its limits are the Storage API's own check, on the declared type: what the bytes
-- really are is checked by the application.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('job-files', 'job-files', false, 5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);

-- The table

-- Target of the foreign key of job_files that includes the company.
alter table public.jobs add constraint jobs_company_id_id_key unique (company_id, id);

create table public.job_files (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  job_id uuid not null,
  object_path text not null unique,
  -- The name the file had for its uploader. Shown as text, never part of a path.
  original_name text not null check (char_length(original_name) between 1 and 200),
  content_type text not null
    check (content_type in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size_bytes integer not null check (size_bytes between 1 and 5242880),
  -- No foreign key: the file stays when its uploader leaves the company.
  uploaded_by uuid not null,
  created_at timestamptz not null default now(),
  foreign key (company_id, job_id) references public.jobs (company_id, id) on delete cascade,
  -- A uuid prints in lower case, so this admits the lower-case form only.
  constraint job_files_object_path_shape check (
    object_path = company_id::text || '/' || job_id::text || '/' || id::text || '.'
      || case content_type
           when 'image/jpeg' then 'jpg'
           when 'image/png' then 'png'
           when 'image/webp' then 'webp'
           when 'application/pdf' then 'pdf'
         end)
);

create index job_files_company_id_job_id_idx
  on public.job_files (company_id, job_id, created_at);
create index job_files_job_id_idx on public.job_files (job_id);

-- Helpers of the policies

-- The parts of an object name, no row for anything that is not the path of a job file. The
-- pattern admits only the lower-case form of a uuid, so the casts cannot fail.
create function private.job_file_path(p_name text)
returns table (company_id uuid, job_id uuid, file_id uuid, ext text)
language sql
immutable
security definer
set search_path = ''
as $$
  select m.parts[1]::uuid, m.parts[2]::uuid, m.parts[3]::uuid, m.parts[4]
  from (
    select regexp_match(p_name, format('^(%1$s)/(%1$s)/(%1$s)\.(jpg|png|webp|pdf)$',
      '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')) as parts
  ) m
  where m.parts is not null
$$;

-- The same rule as the select policy of public.jobs.
create function private.can_read_job(p_job_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.jobs j
    where j.id = p_job_id
      and (
        j.company_id in (select private.company_ids_with_role(
          array['admin', 'manager', 'dispatcher']::public.member_role[]))
        or j.assigned_to = (select auth.uid())
      )
  )
$$;

create function private.can_attach_to_job(p_job_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.can_read_job(p_job_id) and exists (
    select 1 from public.jobs j where j.id = p_job_id and j.status <> 'cancelled'
  )
$$;

-- Admins and managers of the company; the uploader while they still see the job and it is not
-- done.
create function private.may_remove_job_file(p_company_id uuid, p_job_id uuid, p_uploaded_by uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    p_company_id in (select private.company_ids_with_role(
      array['admin', 'manager']::public.member_role[]))
    or (
      p_uploaded_by = (select auth.uid())
      and private.can_read_job(p_job_id)
      and exists (select 1 from public.jobs j where j.id = p_job_id and j.status <> 'done')
    ),
    false)
$$;

create function private.job_file_stored(p_object_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from storage.objects o
    where o.bucket_id = 'job-files' and o.name = p_object_path
  )
$$;

-- The company of the path has to be that of the job.
create function private.can_read_job_object(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from private.job_file_path(p_name) p
    join public.jobs j on j.id = p.job_id and j.company_id = p.company_id
    where private.can_read_job(j.id)
  )
$$;

-- The row comes first: it is where the limit of ten is kept, and its path check ties the name to
-- a job and its company.
create function private.can_upload_job_object(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from private.job_file_path(p_name) p
    join public.job_files f on f.object_path = p_name
    where f.uploaded_by = (select auth.uid())
      and private.can_attach_to_job(f.job_id)
  )
$$;

-- With a row, the rule of the row. An object left without one is for admins and managers.
create function private.can_delete_job_object(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from private.job_file_path(p_name) p
    left join public.job_files f on f.object_path = p_name
    where case
      when f.id is null then p.company_id in (select private.company_ids_with_role(
        array['admin', 'manager']::public.member_role[]))
      else private.may_remove_job_file(f.company_id, f.job_id, f.uploaded_by)
    end
  )
$$;

-- Ten files per job and 60 per company. It runs after the insert policy, so that someone without
-- the job is told nothing about its files. The one lock, on the company row, makes concurrent
-- inserts of a company take turns, and each then counts what the ones before it committed. It
-- covers the count per job too, as every file of a job carries the company of the job. It does
-- not stand in the way of the foreign keys that point at the company. P0004 is assert_failure to
-- PL/pgSQL: a "when others" handler does not catch it.
create function private.limit_job_files()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.companies c where c.id = new.company_id for no key update;
  if (
    select count(*) from public.job_files f
    where f.company_id = new.company_id and f.job_id = new.job_id
  ) > 10 then
    raise exception 'a job takes at most 10 files' using errcode = 'P0004';
  end if;
  -- A path that has a row, a stored object or both is one file.
  if (
    select count(*) from (
      select f.object_path from public.job_files f where f.company_id = new.company_id
      union
      select o.name from storage.objects o
      where o.bucket_id = 'job-files' and o.name like new.company_id::text || '/%'
    ) files
  ) > 60 then
    raise exception 'this company has reached its file limit' using errcode = 'P0006';
  end if;
  return null;
end
$$;

create trigger job_files_limit
  after insert on public.job_files
  for each row execute function private.limit_job_files();

-- Grants

-- Rows are never changed, so there is no update grant. The service role only reads: removing
-- files is done by people, and the reset removes them with their jobs.
revoke all on table public.job_files from public, anon, authenticated, service_role;
grant select, insert, delete on table public.job_files to authenticated;
grant select on table public.job_files to service_role;

revoke all on function
  private.job_file_path(text),
  private.can_read_job(uuid),
  private.can_attach_to_job(uuid),
  private.may_remove_job_file(uuid, uuid, uuid),
  private.job_file_stored(text),
  private.can_read_job_object(text),
  private.can_upload_job_object(text),
  private.can_delete_job_object(text),
  private.limit_job_files()
  from public, anon, authenticated;
-- What a policy calls as the signed-in user. The others are called by these, as their owner.
grant execute on function
  private.can_read_job(uuid),
  private.can_attach_to_job(uuid),
  private.may_remove_job_file(uuid, uuid, uuid),
  private.job_file_stored(text),
  private.can_read_job_object(text),
  private.can_upload_job_object(text),
  private.can_delete_job_object(text)
  to authenticated;

-- Policies on the table

alter table public.job_files enable row level security;

create policy "Who sees a job can read the list of its files"
  on public.job_files for select to authenticated
  using (private.can_read_job(job_id));

create policy "Who sees a job can add files to it unless it is cancelled"
  on public.job_files for insert to authenticated
  with check (private.can_attach_to_job(job_id) and uploaded_by = (select auth.uid()));

-- The stored object goes first. A delete that cascades from a job or a company is not bound.
create policy "Who may remove a file can delete its row after the object"
  on public.job_files for delete to authenticated
  using (
    private.may_remove_job_file(company_id, job_id, uploaded_by)
    and not private.job_file_stored(object_path)
  );

-- Policies on the objects. storage.objects is shared by every bucket and anon holds grants on
-- it, so each policy starts with the bucket and names authenticated. There is no update policy:
-- an object is never overwritten, moved or renamed.

create policy "Who sees a job can read its files"
  on storage.objects for select to authenticated
  using (bucket_id = 'job-files' and private.can_read_job_object(name));

-- A signed upload link is checked when it is made and not when it is used, by whoever holds it,
-- for hours: none can be made.
create policy "Who may attach can upload the file of their row"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'job-files'
    and not storage.allow_only_operation('object.sign_upload_url')
    and private.can_upload_job_object(name)
  );

create policy "Who may remove a file can delete its object"
  on storage.objects for delete to authenticated
  using (bucket_id = 'job-files' and private.can_delete_job_object(name));
