-- memberships: any member reads the rows of their company, only an admin writes them.
begin;
select plan(66);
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

-- insert
select is(
  tests.attempt(w,
    pg_temp.add_outsider(case w when 'outsider' then 'a' else split_part(w, '_', 1) end),
    'public.memberships'),
  '42501 unchanged',
  tests.who(w) || ' cannot add a member to their own company')
from tests.signed_in() w
where tests.role_of(w) is distinct from 'admin' and w <> 'outsider';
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
  tests.effect(w, pg_temp.add_outsider(split_part(w, '_', 1)),
    format('select count(*)::text from public.memberships
            where user_id = %L and company_id = %L',
      tests.uid('outsider'), tests.company(split_part(w, '_', 1)))),
  '1',
  tests.who(w) || ' can add a member to their own company')
from unnest(array['a_admin', 'b_admin']) w;

select is(
  tests.effect(w,
    format('delete from public.memberships where user_id = %L and company_id = %L',
      tests.uid('outsider'), tests.company(split_part(w, '_', 1))),
    format('select count(*)::text from public.memberships
            where user_id = %L and company_id = %L',
      tests.uid('outsider'), tests.company(split_part(w, '_', 1)))),
  '0',
  tests.who(w) || ' can remove a member of their own company')
from unnest(array['a_admin', 'b_admin']) w;

-- Last, because it empties company A.
select is(
  tests.effect('a_admin', 'delete from public.memberships',
    format(
      'select format(''%%s %%s'',
         count(*) filter (where user_id = %L),
         count(*) filter (where company_id = %L))
       from public.memberships', tests.uid('a_tech1'), tests.company('b'))),
  '0 5',
  'an admin of company A deleting every membership leaves company B untouched');

select * from finish();
rollback;
