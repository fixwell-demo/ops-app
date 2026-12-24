-- jobs: admin, manager and dispatcher see and write all jobs of their company; a technician
-- sees and updates only the jobs assigned to them; only admin and manager delete.
begin;
select plan(82);
select tests.create_fixture();

create function pg_temp.is_office(label text) returns boolean language sql as $$
  select coalesce(tests.role_of(label) in ('admin', 'manager', 'dispatcher'), false)
$$;

create function pg_temp.is_tech(label text) returns boolean language sql as $$
  select coalesce(tests.role_of(label) like 'tech%', false)
$$;

create function pg_temp.may_delete(label text) returns boolean language sql as $$
  select coalesce(tests.role_of(label) in ('admin', 'manager'), false)
$$;

create function pg_temp.new_job(c text, marker text, assignee uuid default null)
returns text language sql as $$
  select format(
    'insert into public.jobs (company_id, title, service_type, address, assigned_to)
     values (%L, %L, %L, %L, %L)',
    tests.company(c), marker, 'plumbing', '4 Dune Way, Northbay', assignee)
$$;

-- select
select is(
  tests.read_as(w, 'select id from public.jobs'),
  tests.ids(tests.job(split_part(w, '_', 1) || '_tech1'),
    tests.job(split_part(w, '_', 1) || '_tech2'),
    tests.job(split_part(w, '_', 1) || '_open')),
  tests.who(w) || ' sees every job of their own company and no other')
from tests.members() w where pg_temp.is_office(w);
select is(
  tests.read_as(w, 'select id from public.jobs'),
  tests.ids(tests.job(w)),
  tests.who(w) || ' sees only the job assigned to them')
from tests.members() w where pg_temp.is_tech(w);
select is(tests.read_as('outsider', 'select id from public.jobs'), '{}',
  tests.who('outsider') || ' sees no job');
select is(tests.read_as('anon', 'select id from public.jobs'), 'error 42501',
  tests.who('anon') || ' cannot read jobs');

-- insert
select is(
  tests.attempt(w,
    pg_temp.new_job(split_part(w, '_', 1), 'refused ' || w, tests.uid(w)),
    'public.jobs'),
  '42501 unchanged',
  tests.who(w) || ' cannot create a job, not even one assigned to themselves')
from tests.members() w where pg_temp.is_tech(w);
select is(
  tests.attempt('outsider', pg_temp.new_job(c, 'refused outsider'), 'public.jobs'),
  '42501 unchanged',
  tests.who('outsider') || ' cannot create a job in company ' || upper(c))
from unnest(array['a', 'b']) c;
select is(
  tests.attempt(w,
    pg_temp.new_job(tests.other(split_part(w, '_', 1)), 'refused ' || w),
    'public.jobs'),
  '42501 unchanged',
  tests.who(w) || ' cannot create a job in the other company')
from tests.members() w;
select is(
  tests.attempt('anon', pg_temp.new_job('a', 'refused anon'), 'public.jobs'),
  '42501 unchanged',
  tests.who('anon') || ' cannot create a job');
select is(
  tests.effect(w,
    pg_temp.new_job(split_part(w, '_', 1), 'created by ' || w,
      tests.uid(split_part(w, '_', 1) || '_tech1')),
    format('select count(*)::text from public.jobs where title = %L and company_id = %L',
      'created by ' || w, tests.company(split_part(w, '_', 1)))),
  '1',
  tests.who(w) || ' can create an assigned job in their own company')
from tests.members() w where pg_temp.is_office(w);

-- delete (before update, so that the technicians' own jobs are still the fixture ones)
select is(
  tests.effect(w,
    format('delete from public.jobs where title = %L', 'created by ' || w),
    format('select count(*)::text from public.jobs where title = %L', 'created by ' || w)),
  '0',
  tests.who(w) || ' can delete a job of their own company')
from tests.members() w where pg_temp.may_delete(w);
select is(
  tests.attempt(w, 'delete from public.jobs', 'public.jobs'),
  'unchanged',
  tests.who(w) || ' cannot delete any job')
from tests.signed_in() w where not pg_temp.may_delete(w);
select is(
  tests.attempt('anon', 'delete from public.jobs', 'public.jobs'),
  '42501 unchanged',
  tests.who('anon') || ' cannot delete a job');
select is(
  tests.attempt(w,
    format('delete from public.jobs where id = %L',
      tests.job(tests.other(split_part(w, '_', 1)) || '_open')),
    'public.jobs'),
  'unchanged',
  tests.who(w) || ' cannot delete a job of the other company')
from tests.members() w where pg_temp.may_delete(w);

-- update. Statements without a WHERE clause leave only the update policy in the way.
-- The jobs left over from the insert checks are removed first: they are assigned to technician 1.
delete from public.jobs where title like 'created by %';

select is(
  tests.attempt('outsider', $$ update public.jobs set notes = 'edited' $$, 'public.jobs'),
  'unchanged',
  tests.who('outsider') || ' cannot update any job');
select is(
  tests.attempt('anon', $$ update public.jobs set notes = 'edited' $$, 'public.jobs'),
  '42501 unchanged',
  tests.who('anon') || ' cannot update a job');
select is(
  tests.attempt(w,
    format('update public.jobs set notes = %L where id = %L', 'edited by ' || w,
      tests.job(tests.other(split_part(w, '_', 1)) || '_tech1')),
    'public.jobs'),
  'unchanged',
  tests.who(w) || ' cannot update a job of the other company')
from tests.members() w;
select is(
  tests.attempt(w,
    format('update public.jobs set notes = %L where id = %L', 'edited by ' || w,
      tests.job(split_part(w, '_', 1) ||
        case tests.role_of(w) when 'tech1' then '_tech2' else '_tech1' end)),
    'public.jobs'),
  'unchanged',
  tests.who(w) || ' cannot update the job of a colleague')
from tests.members() w where pg_temp.is_tech(w);
select is(
  tests.attempt(w,
    format('update public.jobs set notes = %L where id = %L', 'edited by ' || w,
      tests.job(split_part(w, '_', 1) || '_open')),
    'public.jobs'),
  'unchanged',
  tests.who(w) || ' cannot update an unassigned job')
from tests.members() w where pg_temp.is_tech(w);
select is(
  tests.effect(w,
    format('update public.jobs set notes = %L', 'edited by ' || w),
    format('select tests.ids(variadic array_agg(id)) from public.jobs where notes = %L',
      'edited by ' || w)),
  tests.ids(tests.job(w)),
  tests.who(w) || ' can update the notes of the job assigned to them, and of no other')
from tests.members() w where pg_temp.is_tech(w);
select is(
  tests.effect(w,
    format('update public.jobs set notes = %L', 'edited by ' || w),
    format('select tests.ids(variadic array_agg(distinct company_id))
            from public.jobs where notes = %L', 'edited by ' || w)),
  tests.ids(tests.company(split_part(w, '_', 1))),
  tests.who(w) || ' can update jobs of their own company, and only those')
from tests.members() w where pg_temp.is_office(w);

-- Last, because it empties company A.
select is(
  tests.effect('a_admin', 'delete from public.jobs',
    format(
      'select tests.ids(variadic array_agg(id)) from public.jobs
       where company_id in (%L, %L) and title not like %L',
      tests.company('a'), tests.company('b'), 'created by %')),
  tests.ids(tests.job('b_tech1'), tests.job('b_tech2'), tests.job('b_open')),
  'an admin of company A deleting every job leaves company B untouched');

select * from finish();
rollback;
