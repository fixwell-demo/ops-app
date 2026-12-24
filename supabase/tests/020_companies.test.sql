-- companies: any member reads, only an admin updates, nobody inserts or deletes.
begin;
select plan(50);
select tests.create_fixture();

-- select
select is(
  tests.read_as(w, 'select id from public.companies'),
  tests.ids(tests.company(split_part(w, '_', 1))),
  tests.who(w) || ' sees their own company and no other')
from tests.members() w;
select is(tests.read_as('outsider', 'select id from public.companies'), '{}',
  tests.who('outsider') || ' sees no company');
select is(tests.read_as('anon', 'select id from public.companies'), 'error 42501',
  tests.who('anon') || ' cannot read companies');

-- insert: no table privilege at all
select is(
  tests.attempt(w,
    format('insert into public.companies (name, slug) values (%L, %L)', 'New', 'new-' || w),
    'public.companies'),
  '42501 unchanged',
  tests.who(w) || ' cannot create a company')
from (select tests.signed_in() union all select 'anon') s(w);

-- delete: no table privilege at all
select is(
  tests.attempt(w, 'delete from public.companies', 'public.companies'),
  '42501 unchanged',
  tests.who(w) || ' cannot delete any company')
from (select tests.signed_in() union all select 'anon') s(w);

-- update. The statements have no WHERE clause on purpose: a WHERE clause would bring the
-- select policy into play and could hide an update policy that is too wide.
select is(
  tests.attempt(w, format('update public.companies set name = %L', 'edited by ' || w),
    'public.companies'),
  'unchanged',
  tests.who(w) || ' cannot update any company')
from tests.signed_in() w
where tests.role_of(w) is distinct from 'admin';
select is(
  tests.attempt('anon', $$ update public.companies set name = 'edited' $$, 'public.companies'),
  '42501 unchanged',
  tests.who('anon') || ' cannot update a company');

select is(
  tests.attempt(w,
    format('update public.companies set name = %L where id = %L', 'edited by ' || w,
      tests.company(tests.other(split_part(w, '_', 1)))),
    'public.companies'),
  'unchanged',
  tests.who(w) || ' cannot update the other company')
from unnest(array['a_admin', 'b_admin']) w;

select is(
  tests.effect(w, format('update public.companies set name = %L', 'edited by ' || w),
    format('select tests.ids(variadic array_agg(id)) from public.companies where name = %L',
      'edited by ' || w)),
  tests.ids(tests.company(split_part(w, '_', 1))),
  tests.who(w) || ' can update their own company, and only that one')
from unnest(array['a_admin', 'b_admin']) w;

select * from finish();
rollback;
