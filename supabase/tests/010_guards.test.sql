-- Schema-wide rules, so that a table or view added later cannot silently skip them.
begin;
select plan(100);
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

-- Security definer functions that signed-in users may call, by signature. Each one has to
-- authorise the caller itself, because row-level security does not apply inside it.
--   decide_reply_draft: it is the only write path for decisions and the outbox, so no API role
--   holds a write grant on those tables; it answers only admins and managers of the company
--   that owns the draft (110_reply_drafts).
--   demo_runs_for: see definer_functions_for_anon.
--   request_deposit, expire_deposit, release_deposit: they are the only write path for the
--   office on deposits, so no API role holds a write grant on that table; each answers only
--   admins and managers of the company of the job or deposit (160_deposits).
create function pg_temp.definer_functions_for_signed_in() returns setof text
language sql as $$
  values ('public.decide_reply_draft(uuid,public.draft_status,text,text,text)'),
    ('public.demo_runs_for(text)'),
    ('public.request_deposit(uuid,uuid,integer)'),
    ('public.expire_deposit(uuid)'),
    ('public.release_deposit(uuid)')
$$;

-- Security definer functions that anonymous visitors may call, by signature.
--   demo_runs_for: it is the only way to read the run log, which holds masked text alone and
--   gives no API role a grant on the table; it takes a skill and returns 50 rows at most
--   (140_demo_runs).
create function pg_temp.definer_functions_for_anon() returns setof text
language sql as $$
  values ('public.demo_runs_for(text)')
$$;

-- Exemptions are by signature, so that an overload is still reported. ingest_inquiry_event is in
-- public because the API exposes only that schema, and is security definer so that the service
-- role needs no right to write the delivery log. reset_demo is there for the server's nightly
-- reset: it rewrites every company and the demo accounts, which no grant of the service role
-- covers, and the service role alone may call it (130_reset_demo). job_file_orphans is there for
-- the same reset: it names the stored files that have no row, and the service role alone may call
-- it. apply_stripe_event is there for the webhook, and set_subcontractor_account for the setup
-- script of the connected accounts; claim_outbound_events and finish_outbound_event are how the
-- server delivers the outbound events. The service role alone may call these four, and needs no
-- write grant on the tables (160_deposits). The next guard limits who may call each kind.
create function pg_temp.functions_bypassing_rls() returns setof text language sql as $$
  select p.proname::text from pg_temp.public_functions() p
  where p.prosecdef
    and not exists (
      select 1
      from (
        select pg_temp.definer_functions_for_signed_in()
        union all
        select 'public.ingest_inquiry_event(text,uuid,text,text,jsonb,jsonb,integer)'
        union all
        select 'public.reset_demo()'
        union all
        select 'public.job_file_orphans()'
        union all
        select 'public.apply_stripe_event(text,text,text,boolean,jsonb)'
        union all
        select 'public.set_subcontractor_account(uuid,text)'
        union all
        select 'public.claim_outbound_events(integer)'
        union all
        select 'public.finish_outbound_event(uuid,boolean,text)'
      ) exempt(signature)
      where to_regprocedure(exempt.signature)::oid = p.oid)
$$;

-- Such a function ignores row-level security, so execute is its only gate. Grantee 0 is PUBLIC.
create function pg_temp.definer_functions_beyond_service_role() returns setof text
language sql as $$
  select distinct p.proname::text from pg_temp.public_functions() p
  cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
  where p.prosecdef
    and a.grantee not in (p.proowner, 'service_role'::regrole)
    and not (
      a.grantee = 'authenticated'::regrole
      and exists (
        select 1 from pg_temp.definer_functions_for_signed_in() allowed(signature)
        where to_regprocedure(allowed.signature)::oid = p.oid))
    and not (
      a.grantee = 'anon'::regrole
      and exists (
        select 1 from pg_temp.definer_functions_for_anon() allowed(signature)
        where to_regprocedure(allowed.signature)::oid = p.oid))
$$;

-- An allow-listed function that is missing, or could be tricked by the caller's search_path.
create function pg_temp.unsafe_definer_functions_for_signed_in() returns setof text
language sql as $$
  select allowed.signature
  from (
    select pg_temp.definer_functions_for_signed_in()
    union
    select pg_temp.definer_functions_for_anon()
  ) allowed(signature)
  left join pg_proc p on p.oid = to_regprocedure(allowed.signature)::oid
  where not coalesce(p.proconfig @> array['search_path=""'], false)
$$;

create function pg_temp.functions_with_search_path() returns setof text language sql as $$
  select proname::text from pg_temp.public_functions()
  where not coalesce(proconfig @> array['search_path=""'], false)
$$;

create function pg_temp.functions_open_to_anon() returns setof text language sql as $$
  select p.proname::text from pg_temp.public_functions() p
  where has_function_privilege('anon', p.oid, 'execute')
    and not exists (
      select 1 from pg_temp.definer_functions_for_anon() allowed(signature)
      where to_regprocedure(allowed.signature)::oid = p.oid)
$$;

-- Functions in schema private that signed-in users may execute: the ones policies call, and the
-- one behind public.run_isolation_check, which runs with the rights of its caller. A grant on any
-- other would let SQL that runs as a user reach it.
create function pg_temp.private_functions_for_signed_in() returns setof text
language sql as $$
  values ('private.my_company_ids()'),
    ('private.company_ids_with_role(public.member_role[])'),
    ('private.inquiry_has_decision(uuid)'),
    ('private.realtime_company_id(text)'),
    ('private.can_read_job(uuid)'),
    ('private.can_attach_to_job(uuid)'),
    ('private.may_remove_job_file(uuid,uuid,uuid)'),
    ('private.job_file_stored(text)'),
    ('private.can_read_job_object(text)'),
    ('private.can_upload_job_object(text)'),
    ('private.can_delete_job_object(text)'),
    ('private.run_isolation_check()')
$$;

create function pg_temp.private_functions_beyond_allow_list() returns setof text
language sql as $$
  select p.proname::text from pg_proc p
  where p.pronamespace = to_regnamespace('private')
    and has_function_privilege('authenticated', p.oid, 'execute')
    and not exists (
      select 1 from pg_temp.private_functions_for_signed_in() allowed(signature)
      where to_regprocedure(allowed.signature)::oid = p.oid)
$$;

-- storage.objects is not this project's table: every bucket shares it and anon holds grants on it.
-- So each policy of the project names signed-in users and starts with its bucket, joined to the
-- rest by "and", and none allows an update.
create function pg_temp.unrestricted_storage_policies() returns setof text language sql as $$
  select policyname::text from pg_policies
  where schemaname = 'storage'
    and (roles <> array['authenticated']::name[]
      or cmd not in ('SELECT', 'INSERT', 'DELETE')
      or coalesce(qual, with_check) !~ '^\(\(bucket_id = ''job-files''::text\) AND ')
$$;

-- A new way to write an object (copy, resumable, S3, or one a later version of the service
-- adds) has to fail closed: each policy that writes names the operations it answers, joined by
-- "and" right after the bucket. A list of what is refused would let the next one through.
create function pg_temp.storage_writes_without_allow_list() returns setof text
language sql as $$
  select policyname::text from pg_policies
  where schemaname = 'storage' and cmd in ('INSERT', 'ALL')
    and coalesce(with_check, qual, '') !~ ('^\(\(bucket_id = ''job-files''::text\) AND '
      || 'storage\.allow_any_operation\(ARRAY\[[^]]+\]\)( AND |\)$)')
$$;

select has_table('public'::name, t::name, 'table public.' || t || ' exists')
from unnest(array['companies', 'memberships', 'inquiries', 'jobs', 'inbound_events',
  'reply_drafts', 'outbox', 'job_files', 'demo_runs', 'subcontractors', 'deposits',
  'stripe_events', 'outbound_events']) t;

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
  'every function in schema public runs with the rights of its caller, bar the named exemption');
select is_empty('select pg_temp.definer_functions_beyond_service_role()',
  'every security definer function in schema public is executable by the service role only, '
    || 'bar signed-in users and anonymous visitors on the allow-listed ones');
select is_empty('select pg_temp.unsafe_definer_functions_for_signed_in()',
  'every allow-listed security definer function exists and has an empty search_path');
select is_empty('select pg_temp.functions_with_search_path()',
  'every function in schema public has an empty search_path');
select is_empty('select pg_temp.functions_open_to_anon()',
  'an anonymous visitor cannot execute any function in schema public, bar the allow-listed one');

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
-- The delivery log is written by ingest_inquiry_event alone.
select table_privs_are('public', 'inbound_events', r, array['SELECT'],
  'the ' || r || ' role may only select inbound_events')
from unnest(array['authenticated', 'service_role']) r;

-- Drafts and the outbox are written by database functions alone.
select table_privs_are('public', t, r, array['SELECT'],
  'the ' || r || ' role may only select ' || t)
from unnest(array['reply_drafts', 'outbox']) t,
     unnest(array['authenticated', 'service_role']) r;
select is_empty(
  $$ select t || ' ' || r from unnest(array['reply_drafts', 'outbox']) t,
       unnest(array['authenticated', 'service_role']) r
     where has_any_column_privilege(r, 'public.' || t, 'insert, update') $$,
  'no API role may write even a single column of a draft or an outbox row');

-- The run log is written by the database alone and read through demo_runs_for.
select table_privs_are('public', 'demo_runs', 'authenticated', array[]::text[],
  'signed-in users hold nothing on demo_runs');
select table_privs_are('public', 'demo_runs', 'service_role', array['SELECT'],
  'the service_role role may only select demo_runs');
select ok(not has_any_column_privilege(r, 'public.demo_runs', 'select, insert, update'),
  'the ' || r || ' role cannot reach even a single column of the run log')
from unnest(array['anon', 'authenticated']) r;

-- A file is added and removed, never changed.
select table_privs_are('public', 'job_files', 'authenticated',
  array['SELECT', 'INSERT', 'DELETE'],
  'signed-in users hold exactly select, insert and delete on job_files');
select table_privs_are('public', 'job_files', 'service_role', array['SELECT'],
  'the service_role role may only select job_files');
select ok(not has_any_column_privilege('authenticated', 'public.job_files', 'update'),
  'signed-in users cannot update even a single column of a file');

-- Subcontractors, deposits and outbound events are written by database functions and the seed
-- alone. The record of the Stripe events and the connected accounts are not reached through the
-- API at all.
select table_privs_are('public', t, r, array['SELECT'],
  'the ' || r || ' role may only select ' || t)
from unnest(array['subcontractors', 'deposits', 'outbound_events']) t,
     unnest(array['authenticated', 'service_role']) r;
select table_privs_are('public', 'stripe_events', r, array[]::text[],
  'the ' || r || ' role holds nothing on stripe_events')
from unnest(array['anon', 'authenticated', 'service_role']) r;
select table_privs_are('private', 'connected_accounts', r, array[]::text[],
  'the ' || r || ' role holds nothing on connected_accounts')
from unnest(array['anon', 'authenticated', 'service_role']) r;

select is_empty('select pg_temp.unrestricted_storage_policies()',
  'every policy on storage is for signed-in users, on the job-files bucket, and none updates');

select is_empty('select pg_temp.storage_writes_without_allow_list()',
  'every insert policy on storage names the operations it answers');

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
select is_empty('select pg_temp.private_functions_beyond_allow_list()',
  'signed-in users can execute only the allow-listed functions of schema private');
select is_empty(
  $$ select signature from pg_temp.private_functions_for_signed_in() allowed(signature)
     where not coalesce(has_function_privilege(
       'authenticated', to_regprocedure(signature)::oid, 'execute'), false) $$,
  'every allow-listed private function exists and signed-in users can execute it');

-- The isolation check counts as a role of its own, which must stay what a signed-in user is:
-- bound by the same policies, holding nothing more, and not to be assumed by the API.
select ok(
  (select not (rolcanlogin or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb
     or rolreplication) from pg_roles where rolname = 'isolation_probe'),
  'isolation_probe cannot log in, bypass row-level security or create roles and databases');
select is(
  (select array_agg(m.roleid::regrole::text) from pg_auth_members m
   where m.member = 'isolation_probe'::regrole),
  array['authenticated'],
  'it is a member of authenticated and of nothing else');
select ok(not pg_has_role(r, 'isolation_probe', 'member'),
  'the ' || r || ' role cannot become isolation_probe')
from unnest(array['anon', 'authenticated', 'service_role', 'authenticator']) r;
select is(
  (select array_agg(p.oid::regprocedure::text) from pg_proc p
   where p.proowner = 'isolation_probe'::regrole),
  array['private.run_isolation_check()'],
  'it owns the counting function and no other');
select is_empty(
  $$ select c.relname from pg_class c where c.relowner = 'isolation_probe'::regrole $$,
  'it owns no table, so no policy is skipped for it');

-- The guards themselves must catch an offending object; all of this is rolled back.
create table public.guard_probe (id int);
grant select on public.guard_probe to anon;
create view public.guard_probe_view as select id from public.guard_probe;
create function public.guard_probe_function() returns int
  language sql security definer as 'select 1';
grant execute on function public.guard_probe_function() to anon;
create function public.guard_probe_signed_in() returns int
  language sql security definer set search_path = '' as 'select 1';
grant execute on function public.guard_probe_signed_in() to authenticated;
grant execute on function
  public.decide_reply_draft(uuid, public.draft_status, text, text, text) to anon;
grant execute on function public.reset_demo() to authenticated;
grant execute on function public.job_file_orphans() to authenticated;
grant execute on function public.apply_stripe_event(text, text, text, boolean, jsonb)
  to authenticated;
grant execute on function public.release_deposit(uuid) to anon;
create function private.guard_probe_private() returns int
  language sql security definer set search_path = '' as 'select 1';
grant execute on function private.guard_probe_private() to authenticated;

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
select ok('guard_probe_function' in (select pg_temp.definer_functions_beyond_service_role()),
  'the guard reports a new security definer function that another role may execute');
select ok('guard_probe_function' in (select pg_temp.functions_with_search_path()),
  'the guard reports a new function without an empty search_path');
select ok('guard_probe_function' in (select pg_temp.functions_open_to_anon()),
  'the guard reports a new function that an anonymous visitor may execute');

select ok('guard_probe_signed_in' in (select pg_temp.definer_functions_beyond_service_role()),
  'the guard reports a security definer function for signed-in users that is not allow-listed');
select ok('decide_reply_draft' in (select pg_temp.definer_functions_beyond_service_role()),
  'the guard still reports an allow-listed function that another role may execute');
select ok('reset_demo' in (select pg_temp.definer_functions_beyond_service_role()),
  'the guard reports reset_demo once another role than the service role may execute it');
select ok('job_file_orphans' in (select pg_temp.definer_functions_beyond_service_role()),
  'the guard reports job_file_orphans once another role than the service role may execute it');
select ok('apply_stripe_event' in (select pg_temp.definer_functions_beyond_service_role()),
  'the guard reports apply_stripe_event once another role than the service role may execute it');
select ok('release_deposit' in (select pg_temp.definer_functions_beyond_service_role()),
  'the guard reports release_deposit once an anonymous visitor may execute it');
select ok('guard_probe_private' in (select pg_temp.private_functions_beyond_allow_list()),
  'the guard reports a private function for signed-in users that is not allow-listed');

create policy guard_probe_any_bucket on storage.objects for select to authenticated using (true);
create policy guard_probe_either on storage.objects for select to authenticated
  using ((bucket_id = 'job-files' and name <> '') or name <> '');
create policy guard_probe_public on storage.objects for select
  using (bucket_id = 'job-files' and name <> '');
create policy guard_probe_update on storage.objects for update to authenticated
  using (bucket_id = 'job-files' and name <> '');
select ok(p in (select pg_temp.unrestricted_storage_policies()),
  'the guard reports the storage policy ' || p)
from unnest(array['guard_probe_any_bucket', 'guard_probe_either', 'guard_probe_public',
  'guard_probe_update']) p;
drop policy guard_probe_any_bucket on storage.objects;
drop policy guard_probe_either on storage.objects;
drop policy guard_probe_public on storage.objects;
drop policy guard_probe_update on storage.objects;

create policy guard_probe_no_list on storage.objects for insert to authenticated
  with check (bucket_id = 'job-files' and name <> '');
create policy guard_probe_deny_list on storage.objects for insert to authenticated
  with check (bucket_id = 'job-files' and not storage.allow_only_operation('object.copy'));
create policy guard_probe_list_or on storage.objects for insert to authenticated
  with check (bucket_id = 'job-files'
    and (storage.allow_any_operation(array['object.upload']) or name <> ''));
create policy guard_probe_list on storage.objects for insert to authenticated
  with check (bucket_id = 'job-files' and storage.allow_any_operation(array['object.upload'])
    and name <> '');
select ok(p in (select pg_temp.storage_writes_without_allow_list()),
  'the guard reports the insert policy ' || p)
from unnest(array['guard_probe_no_list', 'guard_probe_deny_list', 'guard_probe_list_or']) p;
select ok('guard_probe_list' not in (select pg_temp.storage_writes_without_allow_list()),
  'the guard accepts an insert policy with the allow-list');
drop policy guard_probe_no_list on storage.objects;
drop policy guard_probe_deny_list on storage.objects;
drop policy guard_probe_list_or on storage.objects;
drop policy guard_probe_list on storage.objects;

select * from finish();
rollback;
