-- create_job_from_inquiry: the job and the inquiry's "converted" status are written together,
-- with the rights of the caller.
begin;
select plan(42);
select tests.create_fixture();

-- Inquiries of company A without a job, unlike the fixture ones. The key names who converts it.
create temp table probe (key text primary key, id uuid not null default gen_random_uuid(),
  status public.inquiry_status not null, service_type public.service_type not null);
insert into probe (key, status, service_type) values
  ('a_manager new', 'new', 'cleaning'),
  ('a_manager in_review', 'in_review', 'appliance_repair'),
  ('a_dispatcher new', 'new', 'electrical'),
  ('a_dispatcher in_review', 'in_review', 'other'),
  ('closed', 'closed', 'plumbing'),
  ('untouched', 'new', 'plumbing'),
  ('server', 'new', 'plumbing');
insert into public.inquiries
  (id, company_id, source, status, service_type, customer_name, message)
select id, tests.company('a'), 'phone', status, service_type, 'Robin Sample', 'Please call back.'
from probe;

create function pg_temp.inquiry(label text) returns uuid language sql as $$
  select id from probe where key = label
$$;

create function pg_temp.convert(
  inquiry uuid,
  title text default 'Replace the tap washer',
  address text default '5 Elm Court, Northbay'
) returns text language sql as $$
  select format('select public.create_job_from_inquiry(%L, %L, %L)', inquiry, title, address)
$$;

-- The sqlstate and message of the error `statement` raises for `label`.
create function pg_temp.failure(label text, statement text) returns text
language plpgsql as $$
declare
  result text := 'no error';
begin
  if label = 'anon' then perform tests.login_anon(); else perform tests.login_as(label); end if;
  begin
    execute statement;
  exception when others then
    result := sqlstate || ' ' || sqlerrm;
  end;
  perform tests.logout();
  return result;
end $$;

-- An inquiry's status and the number of jobs that link to it, as the owner sees them.
create function pg_temp.state(inquiry uuid) returns text language sql as $$
  select i.status || ', jobs: ' ||
    (select count(*) from public.jobs j where j.inquiry_id = i.id)
  from public.inquiries i
  where i.id = inquiry
$$;

-- The function itself
select has_function('public', 'create_job_from_inquiry',
  array['uuid', 'text', 'text', 'timestamp with time zone'],
  'public.create_job_from_inquiry(uuid, text, text, timestamptz) exists');
select is(
  (select prorettype::regtype::text from pg_proc
   where oid = to_regprocedure('public.create_job_from_inquiry(uuid,text,text,timestamptz)')),
  'uuid', 'it returns the id of the new job');
select is(
  (select prosecdef from pg_proc
   where oid = to_regprocedure('public.create_job_from_inquiry(uuid,text,text,timestamptz)')),
  false, 'it runs with the rights of its caller (security invoker)');
select is(
  (select proconfig from pg_proc
   where oid = to_regprocedure('public.create_job_from_inquiry(uuid,text,text,timestamptz)')),
  array['search_path=""'], 'it has an empty search_path');
select ok(
  not has_function_privilege('anon',
    to_regprocedure('public.create_job_from_inquiry(uuid,text,text,timestamptz)'), 'execute'),
  'an anonymous visitor may not execute it');
select ok(
  (select not exists (
     select 1
     from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
     where a.grantee = 0)
   from pg_proc p
   where p.oid = to_regprocedure('public.create_job_from_inquiry(uuid,text,text,timestamptz)')),
  'it is not executable by PUBLIC');
select ok(
  has_function_privilege(r,
    to_regprocedure('public.create_job_from_inquiry(uuid,text,text,timestamptz)'), 'execute'),
  'the ' || r || ' role may execute it')
from unnest(array['authenticated', 'service_role']) r;

-- Refusals, while every probe inquiry is still unconverted
create temp table jobs_before as select count(*)::int as total from public.jobs;
select is(
  tests.read_as(w, pg_temp.convert(pg_temp.inquiry('untouched'))), '{NULL}',
  tests.who(w) || ' gets null for an inquiry of company A')
from unnest(array['b_manager', 'b_dispatcher', 'a_tech1', 'outsider']) w;
select is(
  pg_temp.failure('anon', pg_temp.convert(pg_temp.inquiry('untouched'))),
  '42501 permission denied for function create_job_from_inquiry',
  tests.who('anon') || ' cannot call it');
select is(
  tests.read_as('a_manager', pg_temp.convert(gen_random_uuid())), '{NULL}',
  'an inquiry that does not exist gives null');
select is(pg_temp.state(pg_temp.inquiry('untouched')), 'new, jobs: 0',
  'none of the refused callers changed the inquiry or created a job for it');
select is((select count(*)::int from public.jobs), (select total from jobs_before),
  'none of the refused callers created any job');

-- Atomicity, and the checks of the tables
select is(
  pg_temp.failure('a_manager',
    pg_temp.convert(pg_temp.inquiry('untouched'), title => repeat('x', 201))),
  '23514 new row for relation "jobs" violates check constraint "jobs_title_check"',
  'a title of 201 characters is refused');
select is(pg_temp.state(pg_temp.inquiry('untouched')), 'new, jobs: 0',
  'a refused title leaves the inquiry unconverted');
select is(
  pg_temp.failure('a_dispatcher',
    pg_temp.convert(pg_temp.inquiry('untouched'), address => repeat('x', 501))),
  '23514 new row for relation "jobs" violates check constraint "jobs_address_check"',
  'an address of 501 characters is refused');
select is(pg_temp.state(pg_temp.inquiry('untouched')), 'new, jobs: 0',
  'a refused address leaves the inquiry unconverted');

-- The second write fails after the job has been inserted.
create function pg_temp.refuse() returns trigger language plpgsql as $$
begin
  raise exception 'the inquiry cannot be written';
end $$;
create trigger refuse_update before update on public.inquiries
  for each row execute function pg_temp.refuse();
select is(
  pg_temp.failure('a_manager', pg_temp.convert(pg_temp.inquiry('untouched'))),
  'P0001 the inquiry cannot be written',
  'a failure while marking the inquiry converted reaches the caller');
select is(pg_temp.state(pg_temp.inquiry('untouched')), 'new, jobs: 0',
  'a failure while marking the inquiry converted leaves no job behind');
drop trigger refuse_update on public.inquiries;

-- Converting. The new cases pass a schedule, the in_review ones leave it out.
create temp table converted as
select p.key, p.id as inquiry_id, p.service_type, w.who, w.scheduled_for,
  tests.read_as(w.who,
    case when w.scheduled_for is null then pg_temp.convert(p.id, 'Job for ' || p.key)
    else format('select public.create_job_from_inquiry(%L, %L, %L, %L)',
      p.id, 'Job for ' || p.key, '5 Elm Court, Northbay', w.scheduled_for)
    end) as returned
from probe p
cross join lateral (
  select split_part(p.key, ' ', 1) as who,
    case p.status when 'new' then '2030-03-04 09:30+00'::timestamptz end as scheduled_for
) w
where p.key like 'a\_%';

select is(
  c.returned,
  (select tests.ids(variadic array_agg(j.id)) from public.jobs j where j.inquiry_id = c.inquiry_id),
  tests.who(c.who) || ' converting an inquiry (' || split_part(c.key, ' ', 2)
    || ') gets the id of the one job linked to it')
from converted c order by c.key;
select results_eq(
  format(
    'select company_id, service_type, title, address, scheduled_for, status::text, assigned_to,
       notes from public.jobs where inquiry_id = %L', c.inquiry_id),
  format(
    'values (%L::uuid, %L::public.service_type, %L::text, %L::text, %L::timestamptz,
       %L::text, null::uuid, %L::text)',
    tests.company('a'), c.service_type, 'Job for ' || c.key, '5 Elm Court, Northbay',
    c.scheduled_for, 'scheduled', ''),
  'the job from "' || c.key || '" has the company and service of the inquiry, the given details, '
    || 'status scheduled and no assignee')
from converted c order by c.key;
select is(pg_temp.state(c.inquiry_id), 'converted, jobs: 1',
  'the inquiry of "' || c.key || '" is converted')
from converted c order by c.key;

-- Once only
select is(
  pg_temp.failure('a_dispatcher', pg_temp.convert(pg_temp.inquiry('a_manager new'))),
  '23514 inquiry is already converted or closed',
  'a converted inquiry cannot be converted again');
select is(pg_temp.state(pg_temp.inquiry('a_manager new')), 'converted, jobs: 1',
  'converting twice creates no second job');
select is(
  pg_temp.failure('a_manager', pg_temp.convert(pg_temp.inquiry('closed'))),
  '23514 inquiry is already converted or closed',
  'a closed inquiry cannot be converted');
select is(pg_temp.state(pg_temp.inquiry('closed')), 'closed, jobs: 0',
  'a closed inquiry stays closed and gets no job');

-- Server-side use
create function pg_temp.convert_as_server(inquiry uuid) returns text
language plpgsql as $$
declare
  result text;
begin
  set local role service_role;
  begin
    result := public.create_job_from_inquiry(inquiry, 'Server job', '5 Elm Court, Northbay');
  exception when others then
    result := 'error ' || sqlstate;
  end;
  reset role;
  return result;
end $$;
select matches(pg_temp.convert_as_server(pg_temp.inquiry('server')), '^[0-9a-f-]{36}$',
  'the service role, for server-side use, gets the id of a new job');
select is(pg_temp.state(pg_temp.inquiry('server')), 'converted, jobs: 1',
  'a conversion by the service role writes both rows');

-- Without the right to insert jobs the caller's own refusal comes through. The policy is only
-- missing until the rollback below.
drop policy "Office staff can create jobs in their company" on public.jobs;
select is(
  pg_temp.failure('a_manager', pg_temp.convert(pg_temp.inquiry('untouched'))),
  '42501 new row violates row-level security policy for table "jobs"',
  'a caller who may not create jobs is refused: the function adds no rights');
select is(pg_temp.state(pg_temp.inquiry('untouched')), 'new, jobs: 0',
  'the refused caller leaves the inquiry unconverted');

select * from finish();
rollback;
