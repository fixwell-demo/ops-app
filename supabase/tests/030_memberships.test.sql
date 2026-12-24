-- memberships: any member reads the rows of their company. An admin changes roles and names and
-- removes members; adding members is left to the server. A company keeps at least one admin.
begin;
select plan(87);
select tests.create_fixture();

create function pg_temp.team(c text) returns text language sql as $$
  select tests.ids(tests.uid(c || '_admin'), tests.uid(c || '_manager'),
    tests.uid(c || '_dispatcher'), tests.uid(c || '_tech1'), tests.uid(c || '_tech2'))
$$;

create function pg_temp.add_outsider(c text) returns text language sql as $$
  select format(
    'insert into public.memberships (company_id, user_id, role, display_name)
     values (%L, %L, %L, %L)',
    tests.company(c), tests.uid('outsider'), 'admin', 'Intruder')
$$;

-- select
select is(
  tests.read_as(w, 'select user_id from public.memberships'),
  pg_temp.team(split_part(w, '_', 1)),
  tests.who(w) || ' sees the team of their own company and nobody else')
from tests.members() w;
select is(tests.read_as('outsider', 'select user_id from public.memberships'), '{}',
  tests.who('outsider') || ' sees no membership');
select is(tests.read_as('anon', 'select user_id from public.memberships'), 'error 42501',
  tests.who('anon') || ' cannot read memberships');

-- Forbidden writes come first, while the outsider still belongs nowhere.

-- insert: no table privilege at all, admins included
select is(
  tests.attempt(w,
    pg_temp.add_outsider(case w when 'outsider' then 'a' else split_part(w, '_', 1) end),
    'public.memberships'),
  '42501 unchanged',
  tests.who(w) || ' cannot add a member to their own company')
from tests.members() w;
select is(
  tests.attempt(w,
    pg_temp.add_outsider(tests.other(split_part(w, '_', 1))),
    'public.memberships'),
  '42501 unchanged',
  tests.who(w) || ' cannot add a member to the other company')
from tests.members() w;
select is(
  tests.attempt('outsider', pg_temp.add_outsider(c), 'public.memberships'),
  '42501 unchanged',
  tests.who('outsider') || ' cannot join company ' || upper(c))
from unnest(array['a', 'b']) c;

-- update and delete without WHERE, so that only the write policy stands in the way
select is(
  tests.attempt(w, $$ update public.memberships set role = 'admin' $$, 'public.memberships'),
  'unchanged',
  tests.who(w) || ' cannot update any membership')
from tests.signed_in() w
where tests.role_of(w) is distinct from 'admin';
select is(
  tests.attempt(w, 'delete from public.memberships', 'public.memberships'),
  'unchanged',
  tests.who(w) || ' cannot delete any membership')
from tests.signed_in() w
where tests.role_of(w) is distinct from 'admin';

select is(
  tests.attempt('anon', pg_temp.add_outsider('a'), 'public.memberships'),
  '42501 unchanged',
  tests.who('anon') || ' cannot add a member');
select is(
  tests.attempt('anon', $$ update public.memberships set role = 'admin' $$,
    'public.memberships'),
  '42501 unchanged',
  tests.who('anon') || ' cannot update a membership');
select is(
  tests.attempt('anon', 'delete from public.memberships', 'public.memberships'),
  '42501 unchanged',
  tests.who('anon') || ' cannot delete a membership');

select is(
  tests.attempt(w,
    format('update public.memberships set display_name = %L where company_id = %L',
      'edited by ' || w, tests.company(tests.other(split_part(w, '_', 1)))),
    'public.memberships'),
  'unchanged',
  tests.who(w) || ' cannot update a membership of the other company')
from unnest(array['a_admin', 'b_admin']) w;
select is(
  tests.attempt(w,
    format('delete from public.memberships where company_id = %L',
      tests.company(tests.other(split_part(w, '_', 1)))),
    'public.memberships'),
  'unchanged',
  tests.who(w) || ' cannot delete a membership of the other company')
from unnest(array['a_admin', 'b_admin']) w;

select is(
  tests.attempt(w,
    format('update public.memberships set role = %L where company_id = %L',
      'manager', tests.company(tests.other(split_part(w, '_', 1)))),
    'public.memberships'),
  'unchanged',
  tests.who(w) || ' cannot change a role in the other company')
from unnest(array['a_admin', 'b_admin']) w;

-- column privileges: who a membership belongs to is fixed, even for an admin
select is(
  tests.attempt(w,
    format('update public.memberships set %I = %L where user_id = %L', col,
      case col when 'user_id' then tests.uid('outsider')
        else tests.company(tests.other(split_part(w, '_', 1))) end,
      tests.uid(split_part(w, '_', 1) || '_tech1')),
    'public.memberships'),
  '42501 unchanged',
  tests.who(w) || ' cannot change the ' || col || ' of a membership')
from unnest(array['a_admin', 'b_admin']) w,
     unnest(array['user_id', 'company_id']) col;

-- what an admin may do
select is(
  tests.effect(w,
    format('update public.memberships set display_name = %L', 'edited by ' || w),
    format('select tests.ids(variadic array_agg(user_id)) from public.memberships
            where display_name = %L', 'edited by ' || w)),
  pg_temp.team(split_part(w, '_', 1)),
  tests.who(w) || ' can update the memberships of their own company, and only those')
from unnest(array['a_admin', 'b_admin']) w;

select is(
  tests.effect(w,
    format('update public.memberships set role = %L where user_id = %L',
      'dispatcher', tests.uid(split_part(w, '_', 1) || '_tech2')),
    format('select role::text from public.memberships where user_id = %L',
      tests.uid(split_part(w, '_', 1) || '_tech2'))),
  'dispatcher',
  tests.who(w) || ' can change the role of a member')
from unnest(array['a_admin', 'b_admin']) w;

select is(
  tests.effect(w,
    format('delete from public.memberships where user_id = %L',
      tests.uid(split_part(w, '_', 1) || '_tech2')),
    format('select count(*)::text from public.memberships where user_id = %L',
      tests.uid(split_part(w, '_', 1) || '_tech2'))),
  '0',
  tests.who(w) || ' can remove a member of their own company')
from unnest(array['a_admin', 'b_admin']) w;

-- the last admin
select is(
  tests.attempt('a_admin', statement, 'public.memberships'), '23514 unchanged',
  'the only admin of a company cannot ' || label)
from (values
  ('demote themselves', format('update public.memberships set role = %L where user_id = %L',
    'manager', tests.uid('a_admin'))),
  ('remove themselves', format('delete from public.memberships where user_id = %L',
    tests.uid('a_admin')))
) v(label, statement);
select throws_ok(statement, '23514', null, label)
from (values
  (format('update public.memberships set role = %L where user_id = %L', 'manager',
    tests.uid('a_admin')), 'without row-level security the only admin still cannot be demoted'),
  (format('delete from public.memberships where user_id = %L', tests.uid('a_admin')),
    'without row-level security the only admin still cannot be removed'),
  (format('delete from auth.users where id = %L', tests.uid('a_admin')),
    'the account of the only admin cannot be deleted while the company exists')
) v(statement, label);
select is(
  tests.effect('a_admin',
    format('update public.memberships set role = %L, display_name = %L where user_id = %L',
      'admin', 'Renamed admin', tests.uid('a_admin')),
    format('select display_name from public.memberships
            where user_id = %L and role = %L', tests.uid('a_admin'), 'admin')),
  'Renamed admin', 'the only admin can still edit their own name');

update public.memberships set role = 'admin' where user_id = tests.uid('a_manager');
select is(
  tests.attempt('a_admin',
    format('update public.memberships set role = %L where company_id = %L and role = %L',
      'manager', tests.company('a'), 'admin'),
    'public.memberships'),
  '23514 unchanged', 'one statement cannot demote both of two admins');
select is(
  tests.attempt('a_admin',
    format('delete from public.memberships where company_id = %L and role = %L',
      tests.company('a'), 'admin'),
    'public.memberships'),
  '23514 unchanged', 'one statement cannot remove both of two admins');
select is(
  tests.effect('a_admin',
    format('update public.memberships set role = %L where user_id = %L', 'manager',
      tests.uid('a_manager')),
    format('select role::text from public.memberships where user_id = %L',
      tests.uid('a_manager'))),
  'manager', 'with two admins, one can demote the other');
update public.memberships set role = 'admin' where user_id = tests.uid('a_manager');
select is(
  tests.effect('a_admin',
    format('update public.memberships set role = %L where user_id = %L', 'manager',
      tests.uid('a_admin')),
    format('select role::text from public.memberships where user_id = %L',
      tests.uid('a_admin'))),
  'manager', 'with two admins, one can demote themselves');
update public.memberships set role = 'admin' where user_id = tests.uid('a_admin');
select is(
  tests.effect('a_admin',
    format('delete from public.memberships where user_id = %L', tests.uid('a_admin')),
    format('select count(*)::text from public.memberships where user_id = %L',
      tests.uid('a_admin'))),
  '0', 'with two admins, one can remove themselves');
select is(
  tests.attempt('a_manager',
    format('delete from public.memberships where user_id = %L', tests.uid('a_manager')),
    'public.memberships'),
  '23514 unchanged', 'the admin who is left is protected again');

-- An admin of B deleting every row: refused by the guard, and with the guard set aside the
-- delete policy alone still keeps the statement inside their company.
select is(
  tests.attempt('b_admin', 'delete from public.memberships', 'public.memberships'),
  '23514 unchanged', 'an admin cannot empty their own company');
alter table public.memberships disable trigger user;
select is(
  tests.effect('b_admin', 'delete from public.memberships',
    format(
      'select format(''%%s %%s'',
         count(*) filter (where company_id = %L),
         count(*) filter (where company_id = %L))
       from public.memberships', tests.company('b'), tests.company('a'))),
  '0 3',
  'the delete policy keeps an admin of company B away from the memberships of company A');
alter table public.memberships enable trigger user;

-- Last, because it removes company A.
select lives_ok(
  format('delete from public.companies where id = %L', tests.company('a')),
  'deleting a company is not stopped by the guard on its last admin');
select is(
  (select count(*)::int from public.memberships where company_id = tests.company('a')),
  0, 'deleting a company removes its memberships');

select * from finish();
rollback;
