-- Tenancy model. The tenant is the company: every row belongs to one, and row-level
-- security decides what a signed-in user reaches from their memberships.
--
-- Rollback (migrations are forward only; `supabase db reset` rebuilds a local database).
-- Removes everything this file creates, including all rows in these tables:
--   drop table public.jobs, public.inquiries, public.memberships, public.companies;
--   drop schema private cascade;
--   drop type public.member_role, public.service_type, public.inquiry_source,
--     public.inquiry_status, public.job_status;
-- The default privileges revoked below stay revoked: that is the platform's own default
-- for new projects.

-- Enums

create type public.member_role as enum ('admin', 'manager', 'dispatcher', 'technician');
create type public.service_type as enum ('plumbing', 'electrical', 'cleaning', 'appliance_repair');
create type public.inquiry_source as enum ('form', 'email', 'voice', 'phone');
create type public.inquiry_status as enum ('new', 'in_review', 'converted', 'closed');
create type public.job_status as enum ('scheduled', 'assigned', 'in_progress', 'done', 'cancelled');

-- Tables. The length checks are a second line behind input validation in the application.

create table public.companies (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 200),
  slug text not null unique check (char_length(slug) between 1 and 63),
  created_at timestamptz not null default now()
);

create table public.memberships (
  company_id uuid not null references public.companies (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.member_role not null,
  display_name text not null check (char_length(display_name) between 1 and 200),
  created_at timestamptz not null default now(),
  primary key (company_id, user_id)
);

create table public.inquiries (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  source public.inquiry_source not null,
  status public.inquiry_status not null default 'new',
  service_type public.service_type not null,
  customer_name text not null check (char_length(customer_name) between 1 and 200),
  customer_email text check (char_length(customer_email) between 1 and 320),
  customer_phone text check (char_length(customer_phone) between 1 and 40),
  message text not null check (char_length(message) between 1 and 5000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Target of the jobs foreign key that includes the company.
  unique (company_id, id)
);

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  inquiry_id uuid,
  title text not null check (char_length(title) between 1 and 200),
  service_type public.service_type not null,
  status public.job_status not null default 'scheduled',
  address text not null check (char_length(address) between 1 and 500),
  scheduled_for timestamptz,
  assigned_to uuid,
  notes text not null default '' check (char_length(notes) <= 5000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- The company is part of both keys, so a job cannot point into another tenant. The column
  -- list on "set null" keeps the job and its company_id when the referenced row goes away.
  foreign key (company_id, inquiry_id) references public.inquiries (company_id, id)
    on delete set null (inquiry_id),
  foreign key (company_id, assigned_to) references public.memberships (company_id, user_id)
    on delete set null (assigned_to)
);

-- Indexes: the columns the policies filter on, and every foreign key. company_id of
-- memberships and inquiries is already covered by their primary key and unique constraint.

create index memberships_user_id_idx on public.memberships (user_id);
create index inquiries_company_id_created_at_idx on public.inquiries (company_id, created_at desc);
create index jobs_company_id_scheduled_for_idx on public.jobs (company_id, scheduled_for);
create index jobs_company_id_inquiry_id_idx on public.jobs (company_id, inquiry_id);
create index jobs_company_id_assigned_to_idx on public.jobs (company_id, assigned_to);
-- The technician policy filters on the assignee alone.
create index jobs_assigned_to_idx on public.jobs (assigned_to);

-- Helper functions. The schema is not exposed through the API.

create schema private;

-- Security definer: a policy on memberships that read memberships would recurse.
create function private.my_company_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.company_id
  from public.memberships m
  where m.user_id = (select auth.uid())
$$;

create function private.company_ids_with_role(roles public.member_role[])
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.company_id
  from public.memberships m
  where m.user_id = (select auth.uid())
    and m.role = any (roles)
$$;

-- Triggers. Their functions follow the same rule as everything else in this schema:
-- security definer, empty search_path, not executable by the API roles.

create function private.set_updated_at()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end
$$;

create function private.forbid_company_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'a row of % cannot move to another company', tg_table_name
    using errcode = '23514';
end
$$;

-- Row-level security cannot compare the old and the new row, hence a trigger. It compares
-- everything except the allowed columns, so a column added later is protected by default.
-- updated_at is left to set_updated_at, which overwrites whatever the caller sends.
create function private.restrict_technician_job_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1
    from public.memberships m
    where m.company_id = old.company_id
      and m.user_id = (select auth.uid())
      and m.role = 'technician'
  )
  and to_jsonb(new) - array['status', 'notes', 'updated_at']
    is distinct from to_jsonb(old) - array['status', 'notes', 'updated_at']
  then
    raise exception 'a technician may change only the status and notes of a job'
      using errcode = '42501';
  end if;
  return new;
end
$$;

create trigger inquiries_set_updated_at
  before update on public.inquiries
  for each row execute function private.set_updated_at();

create trigger jobs_set_updated_at
  before update on public.jobs
  for each row execute function private.set_updated_at();

create trigger memberships_forbid_company_change
  before update on public.memberships
  for each row when (new.company_id is distinct from old.company_id)
  execute function private.forbid_company_change();

create trigger inquiries_forbid_company_change
  before update on public.inquiries
  for each row when (new.company_id is distinct from old.company_id)
  execute function private.forbid_company_change();

create trigger jobs_forbid_company_change
  before update on public.jobs
  for each row when (new.company_id is distinct from old.company_id)
  execute function private.forbid_company_change();

create trigger jobs_restrict_technician_update
  before update on public.jobs
  for each row execute function private.restrict_technician_job_update();

-- Grants

-- Objects added later start closed, as on new Supabase projects: each migration has to grant
-- what it wants reachable. The last statement is not limited to public because Postgres gives
-- execute on new functions to everyone through a global default.
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  revoke all on functions from anon, authenticated, service_role;
alter default privileges for role postgres
  revoke execute on functions from public;

-- Revoke first: on projects with the old defaults these tables were created wide open.
revoke all on table public.companies, public.memberships, public.inquiries, public.jobs
  from public, anon, authenticated, service_role;

grant select, update on table public.companies to authenticated;
grant select, insert, update, delete on table public.memberships, public.inquiries, public.jobs
  to authenticated;
grant all on table public.companies, public.memberships, public.inquiries, public.jobs
  to service_role;

-- Policies call the helpers as the signed-in user. Trigger functions need no grant.
revoke all on all functions in schema private from public, anon, authenticated;
grant usage on schema private to authenticated;
grant execute on function
  private.my_company_ids(),
  private.company_ids_with_role(public.member_role[])
  to authenticated;

-- Policies

alter table public.companies enable row level security;
alter table public.memberships enable row level security;
alter table public.inquiries enable row level security;
alter table public.jobs enable row level security;

create policy "Members can read their company"
  on public.companies for select to authenticated
  using (id in (select private.my_company_ids()));

create policy "Admins can update their company"
  on public.companies for update to authenticated
  using (id in (select private.company_ids_with_role(array['admin']::public.member_role[])))
  with check (id in (select private.company_ids_with_role(array['admin']::public.member_role[])));

create policy "Members can read the team of their company"
  on public.memberships for select to authenticated
  using (company_id in (select private.my_company_ids()));

create policy "Admins can add members to their company"
  on public.memberships for insert to authenticated
  with check (
    company_id in (select private.company_ids_with_role(array['admin']::public.member_role[]))
  );

create policy "Admins can update members of their company"
  on public.memberships for update to authenticated
  using (
    company_id in (select private.company_ids_with_role(array['admin']::public.member_role[]))
  )
  with check (
    company_id in (select private.company_ids_with_role(array['admin']::public.member_role[]))
  );

create policy "Admins can remove members of their company"
  on public.memberships for delete to authenticated
  using (
    company_id in (select private.company_ids_with_role(array['admin']::public.member_role[]))
  );

create policy "Office staff can read inquiries of their company"
  on public.inquiries for select to authenticated
  using (
    company_id in (select private.company_ids_with_role(
      array['admin', 'manager', 'dispatcher']::public.member_role[]))
  );

create policy "Office staff can create inquiries in their company"
  on public.inquiries for insert to authenticated
  with check (
    company_id in (select private.company_ids_with_role(
      array['admin', 'manager', 'dispatcher']::public.member_role[]))
  );

create policy "Office staff can update inquiries of their company"
  on public.inquiries for update to authenticated
  using (
    company_id in (select private.company_ids_with_role(
      array['admin', 'manager', 'dispatcher']::public.member_role[]))
  )
  with check (
    company_id in (select private.company_ids_with_role(
      array['admin', 'manager', 'dispatcher']::public.member_role[]))
  );

create policy "Admins and managers can delete inquiries of their company"
  on public.inquiries for delete to authenticated
  using (
    company_id in (select private.company_ids_with_role(
      array['admin', 'manager']::public.member_role[]))
  );

-- A job can only be assigned to a member of its company (foreign key), so matching the
-- assignee is enough to keep a technician inside their tenant.
create policy "Staff read company jobs, technicians their assigned ones"
  on public.jobs for select to authenticated
  using (
    company_id in (select private.company_ids_with_role(
      array['admin', 'manager', 'dispatcher']::public.member_role[]))
    or assigned_to = (select auth.uid())
  );

create policy "Office staff can create jobs in their company"
  on public.jobs for insert to authenticated
  with check (
    company_id in (select private.company_ids_with_role(
      array['admin', 'manager', 'dispatcher']::public.member_role[]))
  );

-- Which columns a technician may change is enforced by jobs_restrict_technician_update.
create policy "Staff update company jobs, technicians their assigned ones"
  on public.jobs for update to authenticated
  using (
    company_id in (select private.company_ids_with_role(
      array['admin', 'manager', 'dispatcher']::public.member_role[]))
    or assigned_to = (select auth.uid())
  )
  with check (
    company_id in (select private.company_ids_with_role(
      array['admin', 'manager', 'dispatcher']::public.member_role[]))
    or assigned_to = (select auth.uid())
  );

create policy "Admins and managers can delete jobs of their company"
  on public.jobs for delete to authenticated
  using (
    company_id in (select private.company_ids_with_role(
      array['admin', 'manager']::public.member_role[]))
  );
