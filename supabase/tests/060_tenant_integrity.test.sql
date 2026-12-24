-- Rules that hold across tables and roles: rows never cross tenants, technicians change
-- only status and notes, roles count per company, and updated_at is maintained.
begin;
select plan(74);
select tests.create_fixture();

-- updated_at
select is(
  (select count(*)::int from public.inquiries
   where company_id = tests.company('a') and updated_at < now() - interval '1 year')
  + (select count(*)::int from public.jobs
     where company_id = tests.company('a') and updated_at < now() - interval '1 year'),
  5, 'the fixture rows start with an old updated_at');
select is(
  tests.effect('a_dispatcher',
    format('update public.inquiries set status = %L where id = %L', 'closed',
      tests.inquiry('a1')),
    format('select (updated_at >= now())::text from public.inquiries where id = %L',
      tests.inquiry('a1'))),
  'true', 'updating an inquiry refreshes its updated_at');
select is(
  tests.effect('a_tech1',
    format('update public.jobs set status = %L where id = %L', 'in_progress',
      tests.job('a_tech1')),
    format('select (status = %L and updated_at >= now())::text from public.jobs where id = %L',
      'in_progress', tests.job('a_tech1'))),
  'true', 'a technician can change the status of their job, which refreshes its updated_at');

-- 1. company_id is immutable, for every caller
select is(
  tests.attempt(w,
    format('update public.%I set company_id = %L where company_id = %L', t,
      tests.company('b'), tests.company('a')),
    ('public.' || t)::regclass),
  '23514 unchanged',
  tests.who(w) || ' cannot move ' || t || ' rows into company B')
from unnest(array['a_admin', 'a_manager', 'a_dispatcher']) w,
     unnest(array['inquiries', 'jobs']) t;
select is(
  tests.attempt('a_admin',
    format('update public.memberships set company_id = %L where user_id = %L',
      tests.company('b'), tests.uid('a_manager')),
    'public.memberships'),
  '42501 unchanged',
  'an admin of company A cannot move a membership into company B');
select is(
  tests.attempt(w,
    format('update public.inquiries set company_id = %L', tests.company('b')),
    'public.inquiries'),
  'unchanged',
  tests.who(w) || ' cannot move inquiries rows into company B')
from unnest(array['a_tech1', 'outsider']) w;
select is(
  tests.attempt(w,
    format('update public.memberships set company_id = %L', tests.company('b')),
    'public.memberships'),
  '42501 unchanged',
  tests.who(w) || ' cannot move memberships rows into company B')
from unnest(array['a_tech1', 'outsider']) w;
-- Two triggers may object here and their order is not part of the contract.
select matches(
  tests.attempt('a_tech1',
    format('update public.jobs set company_id = %L where id = %L', tests.company('b'),
      tests.job('a_tech1')),
    'public.jobs'),
  '^(23514|42501) unchanged$',
  'technician 1 of company A cannot move their job into company B');

-- The owner of the tables is stopped too: this is not only a policy.
select throws_ok(
  format('update public.%I set company_id = %L where company_id = %L', t,
    tests.company('b'), tests.company('a')),
  '23514', null,
  'even without row-level security, company_id of ' || t || ' cannot change')
from unnest(array['memberships', 'inquiries', 'jobs']) t;

-- 2. a job cannot point into another tenant
select is(
  tests.attempt(w,
    format('insert into public.jobs (company_id, %I, title, service_type, address)
            values (%L, %L, %L, %L, %L)',
      r.col, tests.company('a'), r.target, 'Cross tenant', 'plumbing', '5 Elm Court, Northbay'),
    'public.jobs'),
  '23503 unchanged',
  tests.who(w) || ' cannot create a job that refers to ' || r.label)
from unnest(array['a_admin', 'a_manager', 'a_dispatcher']) w,
     (values ('inquiry_id', tests.inquiry('b1'), 'an inquiry of company B'),
             ('assigned_to', tests.uid('b_tech1'), 'a technician of company B')
     ) r(col, target, label);
select is(
  tests.attempt(w,
    format('update public.jobs set %I = %L where id = %L', r.col, r.target, tests.job('a_open')),
    'public.jobs'),
  '23503 unchanged',
  tests.who(w) || ' cannot point an existing job at ' || r.label)
from unnest(array['a_admin', 'a_manager', 'a_dispatcher']) w,
     (values ('inquiry_id', tests.inquiry('b1'), 'an inquiry of company B'),
             ('assigned_to', tests.uid('b_tech1'), 'a technician of company B')
     ) r(col, target, label);
select is(
  tests.attempt('a_admin',
    format('update public.jobs set assigned_to = %L where id = %L', tests.uid('outsider'),
      tests.job('a_open')),
    'public.jobs'),
  '23503 unchanged',
  'a job cannot be assigned to someone who is not a member of the company');

-- 3. technicians: no reassignment, no other column, no sight of a colleague's job
select is(
  tests.read_as('a_tech1',
    format('select id from public.jobs where id = %L', tests.job('a_tech2'))),
  '{}', 'technician 1 of company A cannot read the job of a colleague');
select is(
  tests.attempt('a_tech1',
    format('update public.jobs set assigned_to = %L where id = %L', tests.uid('a_tech1'),
      tests.job(j)),
    'public.jobs'),
  'unchanged',
  'technician 1 of company A cannot take over the job ' || j)
from unnest(array['a_tech2', 'a_open']) j;
select is(
  tests.attempt('a_tech1',
    format('update public.jobs set %s where id = %L', change, tests.job('a_tech1')),
    'public.jobs'),
  '42501 unchanged',
  'a technician cannot change ' || label || ' of their own job')
from (values
  ('the id', 'id = gen_random_uuid()'),
  ('the linked inquiry', format('inquiry_id = %L', tests.inquiry('a2'))),
  ('the removal of the linked inquiry', 'inquiry_id = null'),
  ('the title', $$ title = 'Other work' $$),
  ('the service type', $$ service_type = 'cleaning' $$),
  ('the address', $$ address = '6 Fern Street, Northbay' $$),
  ('the schedule', $$ scheduled_for = now() + interval '30 days' $$),
  ('the assignee to a colleague', format('assigned_to = %L', tests.uid('a_tech2'))),
  ('the assignee to nobody', 'assigned_to = null'),
  ('the creation time', $$ created_at = '2001-01-01' $$),
  ('the title together with the status', $$ status = 'in_progress', title = 'Other work' $$)
) v(label, change);
select is(
  tests.effect('a_tech1',
    format('update public.jobs set status = %L, notes = %L, title = title,
            assigned_to = assigned_to where id = %L', 'in_progress', 'Washer replaced.',
      tests.job('a_tech1')),
    format('select status::text || %L || notes from public.jobs where id = %L', ' ',
      tests.job('a_tech1'))),
  'in_progress Washer replaced.',
  'a technician can save status and notes while sending other columns unchanged');
select lives_ok(
  format('update public.jobs set title = %L where id = %L', 'Renamed by maintenance',
    tests.job('a_tech1')),
  'a caller without a signed-in user is not limited to status and notes');
select is(
  tests.effect('a_dispatcher',
    format('update public.jobs set assigned_to = %L, title = %L where id = %L',
      tests.uid('a_tech2'), 'Reassigned', tests.job('a_tech1')),
    format('select assigned_to::text from public.jobs where id = %L', tests.job('a_tech1'))),
  tests.uid('a_tech2')::text,
  'a dispatcher can reassign and rename a job');
select is(
  tests.read_as('a_tech1', 'select id from public.jobs'), '{}',
  'a technician no longer sees a job once it is assigned to a colleague');

-- 4. nobody grants themselves or others a way into another company
select is(
  tests.attempt('a_admin',
    format('insert into public.memberships (company_id, user_id, role, display_name)
            values (%L, %L, %L, %L)', tests.company('b'), tests.uid(x), 'admin', 'Intruder'),
    'public.memberships'),
  '42501 unchanged',
  'an admin of company A cannot grant ' ||
    case x when 'a_admin' then 'themselves' else tests.who(x) end ||
    ' a membership in company B')
from unnest(array['a_admin', 'a_tech1', 'outsider']) x;
select is(
  tests.read_as('a_admin',
    format('select id from public.companies where id = %L', tests.company('b'))),
  '{}', 'after those attempts an admin of company A still cannot see company B');

-- Removing what a job refers to keeps the job.
select is(
  tests.effect('a_manager',
    format('delete from public.inquiries where id = %L', tests.inquiry('a1')),
    format('select format(%L, count(*), count(inquiry_id), min(company_id::text))
            from public.jobs where id = %L', '%s %s %s', tests.job('a_tech1'))),
  '1 0 ' || tests.company('a'),
  'deleting an inquiry keeps its job and only clears the link');
select is(
  tests.effect('a_admin',
    format('delete from public.memberships where company_id = %L and user_id = %L',
      tests.company('a'), tests.uid('a_tech2')),
    format('select format(%L, count(*), count(assigned_to), min(company_id::text))
            from public.jobs where id = %L', '%s %s %s', tests.job('a_tech2'))),
  '1 0 ' || tests.company('a'),
  'removing a technician keeps their job and leaves it unassigned');

-- A role counts only in the company where it is held. Make the admin of A a technician of B.
insert into public.memberships (company_id, user_id, role, display_name)
values (tests.company('b'), tests.uid('a_admin'), 'technician', 'Test dual member');
update public.jobs set assigned_to = tests.uid('a_admin') where id = tests.job('b_open');

select is(
  tests.read_as('a_admin',
    format('select id from public.jobs where company_id = %L', tests.company('b'))),
  tests.ids(tests.job('b_open')),
  'an admin of A who is a technician in B sees only their assigned job in B');
select is(
  tests.read_as('a_admin',
    format('select id from public.inquiries where company_id = %L', tests.company('b'))),
  '{}', 'an admin of A who is a technician in B sees no inquiry of B');
select is(
  tests.attempt('a_admin',
    format('delete from public.%I where company_id = %L', t, tests.company('b')),
    ('public.' || t)::regclass),
  'unchanged',
  'an admin of A who is a technician in B cannot delete ' || t || ' of B')
from unnest(array['inquiries', 'jobs', 'memberships']) t;
select is(
  tests.attempt('a_admin',
    format('update public.jobs set title = %L where id = %L', 'Other work',
      tests.job('b_open')),
    'public.jobs'),
  '42501 unchanged',
  'an admin of A who is a technician in B cannot change the title of their job in B');

-- Status rules for callers outside the office: only forward, one step at a time.
create function pg_temp.set_status(to_status text) returns text language sql as $$
  select format('update public.jobs set status = %L where id = %L', to_status,
    tests.job('a_tech1'))
$$;

create function pg_temp.start_at(from_status public.job_status) returns void language sql as $$
  update public.jobs set status = from_status where id = tests.job('a_tech1')
$$;

-- The job was handed to technician 2 above.
update public.jobs set assigned_to = tests.uid('a_tech1') where id = tests.job('a_tech1');

select pg_temp.start_at('assigned');
select is(
  tests.effect('a_tech1', pg_temp.set_status('in_progress'),
    format('select status::text from public.jobs where id = %L', tests.job('a_tech1'))),
  'in_progress', 'a technician can start an assigned job');
select is(
  tests.effect('a_tech1', pg_temp.set_status('done'),
    format('select status::text from public.jobs where id = %L', tests.job('a_tech1'))),
  'done', 'a technician can finish a job in progress');
select is(
  tests.effect('a_tech1',
    format('update public.jobs set notes = %L where id = %L', 'Left the old part.',
      tests.job('a_tech1')),
    format('select status::text || %L || notes from public.jobs where id = %L', ' ',
      tests.job('a_tech1'))),
  'done Left the old part.', 'a technician can add notes without changing the status');

create function pg_temp.refused(from_status public.job_status, to_status public.job_status)
returns text language plpgsql as $$
begin
  perform pg_temp.start_at(from_status);
  return tests.attempt('a_tech1', pg_temp.set_status(to_status::text), 'public.jobs');
end $$;

select is(
  pg_temp.refused(f::public.job_status, t::public.job_status), '42501 unchanged',
  'a technician cannot move a job from ' || f || ' to ' || t)
from (values ('assigned', 'done'), ('assigned', 'cancelled'), ('done', 'in_progress'),
  ('in_progress', 'scheduled')) v(f, t);

select pg_temp.start_at('done');
select is(
  tests.effect(w, pg_temp.set_status('scheduled'),
    format('select status::text from public.jobs where id = %L', tests.job('a_tech1'))),
  'scheduled', tests.who(w) || ' can set any status')
from unnest(array['a_manager']) w;

-- The limit names the roles that are exempt, so anyone else is held to it.
select tests.claim('outsider');
select throws_ok(
  format('update public.jobs set title = %L where id = %L', 'Other work', tests.job('a_open')),
  '42501', null,
  'a signed-in caller with no office role cannot edit a job even where no policy applies');
select tests.logout();

-- A foreign key clearing the assignee is not an edit by the person who removed the member.
insert into public.memberships (company_id, user_id, role, display_name)
values (tests.company('a'), tests.uid('outsider'), 'admin', 'Second admin');
update public.jobs set assigned_to = tests.uid('outsider') where id = tests.job('a_open');
select is(
  tests.effect('outsider',
    format('delete from public.memberships where company_id = %L and user_id = %L',
      tests.company('a'), tests.uid('outsider')),
    format('select format(%L, count(*), count(assigned_to)) from public.jobs where id = %L',
      '%s %s', tests.job('a_open'))),
  '1 0', 'an admin who removes themselves leaves the job assigned to them unassigned');

-- Policies alone would allow these moves for an admin of both companies.
update public.memberships set role = 'admin'
where company_id = tests.company('b') and user_id = tests.uid('a_admin');
select is(
  tests.attempt('a_admin',
    format('update public.%I set company_id = %L where company_id = %L', t,
      tests.company('b'), tests.company('a')),
    ('public.' || t)::regclass),
  '23514 unchanged',
  'even an admin of both companies cannot move ' || t || ' from A to B')
from unnest(array['inquiries', 'jobs']) t;
select is(
  tests.attempt('a_admin',
    format('update public.memberships set company_id = %L where company_id = %L',
      tests.company('b'), tests.company('a')),
    'public.memberships'),
  '42501 unchanged',
  'even an admin of both companies cannot move memberships from A to B');

select * from finish();
rollback;
