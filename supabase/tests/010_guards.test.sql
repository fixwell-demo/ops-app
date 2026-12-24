-- Schema-wide rules, so that a table or view added later cannot silently skip them.
begin;
select plan(35);
select tests.create_fixture();

create function pg_temp.tables_without_rls() returns setof text language sql as $$
  select c.relname::text from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
    and not c.relrowsecurity
$$;

create function pg_temp.tables_without_policy() returns setof text language sql as $$
  select c.relname::text from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
    and not exists (select 1 from pg_policy p where p.polrelid = c.oid)
$$;

create function pg_temp.relations_open_to_anon() returns setof text language sql as $$
  select c.relname::text from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
    and (has_table_privilege('anon', c.oid,
           'select, insert, update, delete, truncate, references, trigger')
      or has_any_column_privilege('anon', c.oid, 'select, insert, update, references'))
$$;

-- A materialized view cannot be security_invoker, so any one of them is reported too.
create function pg_temp.views_bypassing_rls() returns setof text language sql as $$
  select c.relname::text from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('v', 'm')
    and not coalesce((select o.option_value::boolean from pg_options_to_table(c.reloptions) o
                      where o.option_name = 'security_invoker'), false)
$$;

-- Functions in schema public can be called through the API. Those of extensions are not ours.
create function pg_temp.public_functions() returns setof pg_proc language sql as $$
  select p.* from pg_proc p
  where p.pronamespace = 'public'::regnamespace
    and not exists (select 1 from pg_depend d
                    where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
$$;

create function pg_temp.functions_bypassing_rls() returns setof text language sql as $$
  select proname::text from pg_temp.public_functions() where prosecdef
$$;

create function pg_temp.functions_with_search_path() returns setof text language sql as $$
  select proname::text from pg_temp.public_functions()
  where not coalesce(proconfig @> array['search_path=""'], false)
$$;

create function pg_temp.functions_open_to_anon() returns setof text language sql as $$
  select proname::text from pg_temp.public_functions()
  where has_function_privilege('anon', oid, 'execute')
$$;

select has_table('public'::name, t::name, 'table public.' || t || ' exists')
from unnest(array['companies', 'memberships', 'inquiries', 'jobs']) t;

select is_empty('select pg_temp.tables_without_rls()',
  'every table in schema public has row-level security enabled');
select is_empty('select pg_temp.tables_without_policy()',
  'every table in schema public has at least one policy');
select is_empty('select pg_temp.relations_open_to_anon()',
  'an anonymous visitor holds no privilege on any table or view in schema public');
select is_empty('select pg_temp.views_bypassing_rls()',
  'every view in schema public runs with the rights of its caller');
select is_empty(
  $$ select tablename || ': ' || policyname from pg_policies
     where schemaname = 'public' and roles <> array['authenticated']::name[] $$,
  'every policy in schema public applies to signed-in users only');

select is_empty('select pg_temp.functions_bypassing_rls()',
  'every function in schema public runs with the rights of its caller');
select is_empty('select pg_temp.functions_with_search_path()',
  'every function in schema public has an empty search_path');
select is_empty('select pg_temp.functions_open_to_anon()',
  'an anonymous visitor cannot execute any function in schema public');

-- Exact grants, including none of truncate, references or trigger.
select table_privs_are('public', 'companies', 'authenticated', array['SELECT', 'UPDATE'],
  'signed-in users may only select and update companies');
select table_privs_are('public', t, 'authenticated',
  array['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  'signed-in users hold exactly select, insert, update and delete on ' || t)
from unnest(array['inquiries', 'jobs']) t;
select table_privs_are('public', 'memberships', 'authenticated', array['SELECT', 'DELETE'],
  'signed-in users may only select and delete whole memberships');
select ok(not has_any_column_privilege('authenticated', 'public.memberships', 'insert'),
  'signed-in users cannot insert a membership, not even a single column of one');
select is(
  (select array_agg(attname::text order by attname) from pg_attribute
   where attrelid = 'public.memberships'::regclass and attnum > 0 and not attisdropped
     and has_column_privilege('authenticated', attrelid, attnum, 'update')),
  array['display_name', 'role'],
  'signed-in users may update only the role and the display name of a membership');
select ok(
  has_table_privilege('service_role', 'public.' || t, 'select')
    and has_table_privilege('service_role', 'public.' || t, 'insert')
    and has_table_privilege('service_role', 'public.' || t, 'update')
    and has_table_privilege('service_role', 'public.' || t, 'delete'),
  'the service role can read and write ' || t)
from unnest(array['companies', 'memberships', 'inquiries', 'jobs']) t;

-- Helper functions of the policies.
select has_function('private', 'my_company_ids', array[]::text[],
  'private.my_company_ids() exists');
select has_function('private', 'company_ids_with_role', array['public.member_role[]'],
  'private.company_ids_with_role(member_role[]) exists');
select is_empty(
  $$ select proname from pg_proc
     where pronamespace = to_regnamespace('private') and not prosecdef $$,
  'every function in schema private is security definer');
select is_empty(
  $$ select proname from pg_proc
     where pronamespace = to_regnamespace('private')
       and not coalesce(proconfig @> array['search_path=""'], false) $$,
  'every function in schema private has an empty search_path');
select is_empty(
  $$ select proname from pg_proc
     where pronamespace = to_regnamespace('private')
       and has_function_privilege('anon', oid, 'execute') $$,
  'an anonymous visitor cannot execute any function in schema private');
select is(
  (select count(*)::int from pg_proc
   where pronamespace = to_regnamespace('private')
     and proname in ('my_company_ids', 'company_ids_with_role')
     and provolatile = 's' and has_function_privilege('authenticated', oid, 'execute')),
  2, 'signed-in users can execute both helpers, and both are stable');

-- The guards themselves must catch an offending object; all of this is rolled back.
create table public.guard_probe (id int);
grant select on public.guard_probe to anon;
create view public.guard_probe_view as select id from public.guard_probe;
create function public.guard_probe_function() returns int
  language sql security definer as 'select 1';
grant execute on function public.guard_probe_function() to anon;

select ok('guard_probe' in (select pg_temp.tables_without_rls()),
  'the guard reports a new table without row-level security');
select ok('guard_probe' in (select pg_temp.tables_without_policy()),
  'the guard reports a new table without a policy');
select ok('guard_probe' in (select pg_temp.relations_open_to_anon()),
  'the guard reports a new table that an anonymous visitor may read');
select ok('guard_probe_view' in (select pg_temp.views_bypassing_rls()),
  'the guard reports a new view that is not security_invoker');
select ok('guard_probe_function' in (select pg_temp.functions_bypassing_rls()),
  'the guard reports a new function that is security definer');
select ok('guard_probe_function' in (select pg_temp.functions_with_search_path()),
  'the guard reports a new function without an empty search_path');
select ok('guard_probe_function' in (select pg_temp.functions_open_to_anon()),
  'the guard reports a new function that an anonymous visitor may execute');

select * from finish();
rollback;
