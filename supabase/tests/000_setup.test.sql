-- Test helpers, committed on purpose: this schema only ever exists in local and CI databases.
-- The bodies are plpgsql so that they compile before the application tables exist.
create schema if not exists tests;
grant usage on schema tests to anon, authenticated;

create or replace function tests.company(label text) returns uuid
language plpgsql immutable as $$
begin
  case label
    when 'a' then return 'aaaaaaaa-0000-4000-8000-000000000000';
    when 'b' then return 'bbbbbbbb-0000-4000-8000-000000000000';
    else raise exception 'unknown company label: %', label;
  end case;
end $$;

create or replace function tests.uid(label text) returns uuid
language plpgsql immutable as $$
declare
  n int := array_position(
    array['admin', 'manager', 'dispatcher', 'tech1', 'tech2'], split_part(label, '_', 2));
begin
  if label = 'outsider' then
    return 'cccccccc-0000-4000-8000-000000000001';
  end if;
  if n is null or split_part(label, '_', 1) not in ('a', 'b') then
    raise exception 'unknown user label: %', label;
  end if;
  return (repeat(split_part(label, '_', 1), 8) || '-0000-4000-8000-00000000000' || n)::uuid;
end $$;

-- Fixture inquiries: a1, a2, b1, b2.
create or replace function tests.inquiry(label text) returns uuid
language plpgsql immutable as $$
begin
  return (repeat(left(label, 1), 8) || '-1111-4000-8000-00000000000' || substr(label, 2))::uuid;
end $$;

-- Fixture jobs: a_tech1, a_tech2, a_open (unassigned) and the same for b.
create or replace function tests.job(label text) returns uuid
language plpgsql immutable as $$
declare
  n int := array_position(array['tech1', 'tech2', 'open'], split_part(label, '_', 2));
begin
  return (repeat(split_part(label, '_', 1), 8) || '-2222-4000-8000-00000000000' || n)::uuid;
end $$;

create or replace function tests.create_fixture() returns void
language plpgsql as $$
declare
  c text;
  r text;
begin
  insert into auth.users (instance_id, id, aud, role, email)
  select '00000000-0000-0000-0000-000000000000', tests.uid(l), 'authenticated', 'authenticated',
         replace(l, '_', '.') || '@example.com'
  from (select co || '_' || ro as l
        from unnest(array['a', 'b']) co,
             unnest(array['admin', 'manager', 'dispatcher', 'tech1', 'tech2']) ro
        union all select 'outsider') labels;

  foreach c in array array['a', 'b'] loop
    insert into public.companies (id, name, slug)
    values (tests.company(c), 'Test Company ' || upper(c), 'test-company-' || c);

    foreach r in array array['admin', 'manager', 'dispatcher', 'tech1', 'tech2'] loop
      insert into public.memberships (company_id, user_id, role, display_name)
      values (tests.company(c), tests.uid(c || '_' || r),
              (case when r like 'tech%' then 'technician' else r end)::public.member_role,
              'Test ' || r || ' ' || upper(c));
    end loop;

    -- updated_at starts in the past so that the maintenance trigger is observable.
    insert into public.inquiries
      (id, company_id, source, status, service_type, customer_name, customer_email,
       customer_phone, message, updated_at)
    values
      (tests.inquiry(c || '1'), tests.company(c), 'form', 'new', 'plumbing', 'Robin Sample',
       'robin.sample@example.com', '555-0101', 'The kitchen tap is leaking.', '2000-01-01'),
      (tests.inquiry(c || '2'), tests.company(c), 'email', 'in_review', 'electrical',
       'Kim Placeholder', 'kim.placeholder@example.com', '555-0102',
       'A hallway light keeps flickering.', '2000-01-01');

    insert into public.jobs
      (id, company_id, inquiry_id, title, service_type, status, address, scheduled_for,
       assigned_to, updated_at)
    values
      (tests.job(c || '_tech1'), tests.company(c), tests.inquiry(c || '1'), 'Fix kitchen tap',
       'plumbing', 'assigned', '1 Alder Street, Northbay', now() + interval '1 day',
       tests.uid(c || '_tech1'), '2000-01-01'),
      (tests.job(c || '_tech2'), tests.company(c), null, 'Check hallway light', 'electrical',
       'assigned', '2 Birch Lane, Northbay', now() + interval '2 days',
       tests.uid(c || '_tech2'), '2000-01-01'),
      (tests.job(c || '_open'), tests.company(c), null, 'Deep clean flat', 'cleaning',
       'scheduled', '3 Cedar Road, Northbay', null, null, '2000-01-01');
  end loop;
end $$;

-- Identity switching. All of it lasts until the end of the current transaction.
create or replace function tests.login_as(label text) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', tests.uid(label), 'role', 'authenticated')::text, true);
  set local role authenticated;
end $$;

create or replace function tests.login_anon() returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  set local role anon;
end $$;

create or replace function tests.logout() returns void
language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', '', true);
end $$;

-- A signed-in identity without the role switch, so that no policy applies: what a trigger sees
-- when the write comes through a security definer function.
create or replace function tests.claim(label text) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', tests.uid(label), 'role', 'authenticated')::text, true);
end $$;

-- Every signed-in user of the fixture: the ten members, then the outsider.
create or replace function tests.members() returns setof text
language sql immutable as $$
  select co || '_' || ro
  from unnest(array['a', 'b']) co,
       unnest(array['admin', 'manager', 'dispatcher', 'tech1', 'tech2']) ro
$$;

create or replace function tests.signed_in() returns setof text
language sql immutable as $$
  select tests.members() union all select 'outsider'
$$;

-- 'admin', 'manager', 'dispatcher', 'tech1', 'tech2'; null for the outsider.
create or replace function tests.role_of(label text) returns text
language sql immutable as $$ select nullif(split_part(label, '_', 2), '') $$;

create or replace function tests.other(company_label text) returns text
language sql immutable as $$ select case company_label when 'a' then 'b' else 'a' end $$;

-- Subject of a test description.
create or replace function tests.who(label text) returns text
language plpgsql immutable as $$
declare
  c text := upper(split_part(label, '_', 1));
begin
  return case
    when label = 'anon' then 'an anonymous visitor'
    when label = 'outsider' then 'a signed-in user with no membership'
    when split_part(label, '_', 2) = 'admin' then 'an admin of company ' || c
    when split_part(label, '_', 2) = 'tech1' then 'technician 1 of company ' || c
    when split_part(label, '_', 2) = 'tech2' then 'technician 2 of company ' || c
    else 'a ' || split_part(label, '_', 2) || ' of company ' || c
  end;
end $$;

-- A set of ids in the same canonical form that read_as returns.
create or replace function tests.ids(variadic list uuid[]) returns text
language sql immutable as $$ select array(select unnest(list) order by 1)::text $$;

-- The helpers below are called while logged out and leave the caller logged out.

-- First column of `query` as seen by `label`, sorted; 'error <sqlstate>' if it raises.
create or replace function tests.read_as(label text, query text) returns text
language plpgsql as $$
declare
  result text;
begin
  if label = 'anon' then perform tests.login_anon(); else perform tests.login_as(label); end if;
  begin
    execute format('select array(select q.x from (%s) q(x) order by 1)::text', query)
      into result;
  exception when others then
    result := 'error ' || sqlstate;
  end;
  perform tests.logout();
  return result;
end $$;

-- Runs `statement` as `label`, then returns the value of `probe` as seen by the owner;
-- 'error <sqlstate>' if the statement raises.
create or replace function tests.effect(label text, statement text, probe text) returns text
language plpgsql as $$
declare
  result text;
  failure text;
begin
  if label = 'anon' then perform tests.login_anon(); else perform tests.login_as(label); end if;
  begin
    execute statement;
  exception when others then
    failure := 'error ' || sqlstate;
  end;
  perform tests.logout();
  if failure is not null then
    return failure;
  end if;
  execute probe into result;
  return result;
end $$;

create or replace function tests.snapshot(watched regclass) returns jsonb
language plpgsql as $$
declare
  result jsonb;
begin
  execute format(
    'select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text), ''[]'') from %s t',
    watched) into result;
  return result;
end $$;

-- Runs `statement` as `label` and reports what happened to every row of `watched`:
-- 'unchanged', 'changed', or '<sqlstate> unchanged' when the statement raises.
create or replace function tests.attempt(label text, statement text, watched regclass)
returns text
language plpgsql as $$
declare
  before jsonb := tests.snapshot(watched);
  failure text;
begin
  if label = 'anon' then perform tests.login_anon(); else perform tests.login_as(label); end if;
  begin
    execute statement;
  exception when others then
    failure := sqlstate;
  end;
  perform tests.logout();
  return concat_ws(' ', failure,
    case when tests.snapshot(watched) = before then 'unchanged' else 'changed' end);
end $$;

grant execute on all functions in schema tests to anon, authenticated;

select plan(1);
select ok(
  to_regprocedure('tests.create_fixture()') is not null
    and to_regprocedure('tests.login_as(text)') is not null
    and to_regprocedure('tests.logout()') is not null,
  'the test helpers are installed'
);
select * from finish();
