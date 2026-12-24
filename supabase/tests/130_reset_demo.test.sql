-- reset_demo: whatever visitors did, the database is the seed again, or nothing changed.
-- The baseline is private.seed_demo() on an emptied database, in the same transaction as the
-- reset, so now() is the same for both and the columns that are relative to it (created_at,
-- updated_at, scheduled_for, decided_at) are compared too. Only two values are random and left
-- out: auth.users.encrypted_password (salted, and random for admins; checked with crypt) and
-- auth.identities.id.
begin;
select plan(44);

-- The bucket of a used local database may hold files. Only the rows, and only in this
-- transaction.
select set_config('storage.allow_delete_query', 'true', true);
delete from storage.objects where bucket_id = 'job-files';

-- The seeded users: company prefix, then 1 admin, 2 manager, 3 dispatcher, 4 and 5 technicians.
create function pg_temp.seeded_user(company int, n int) returns uuid language sql as $$
  select (repeat(company::text, 8) || '-0000-4000-8000-00000000000' || n)::uuid
$$;

create function pg_temp.row_id(company int, kind int, n int) returns uuid language sql as $$
  select (repeat(company::text, 8) || '-' || repeat(kind::text, 4) || '-4000-8000-00000000000'
    || n)::uuid
$$;

-- Acts as a seeded user from here on, until "reset role".
create function pg_temp.claim(company int, n int) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', pg_temp.seeded_user(company, n), 'role', 'authenticated')::text, true)
$$;

-- Every table the seed fills and every table of the project that a reset has to empty: its
-- number of rows and a digest of them in a stable order.
create function pg_temp.state()
returns table (relation text, total bigint, digest text)
language plpgsql as $$
declare
  t text;
begin
  foreach t in array array['public.companies', 'public.memberships', 'public.inquiries',
    'public.jobs', 'public.reply_drafts', 'public.outbox', 'public.inbound_events',
    'public.job_files', 'public.subcontractors', 'public.deposits', 'public.stripe_events',
    'public.outbound_events', 'private.isolation_checks', 'private.connected_accounts',
    'auth.users', 'auth.identities', 'auth.sessions']
  loop
    return query execute format(
      'select %L::text, count(*),
         md5(coalesce(string_agg(r.j::text, E''\n'' order by r.j::text), ''''))
       from (select to_jsonb(x) - %L::text[] as j from %s x) r',
      t,
      case t when 'auth.users' then '{encrypted_password}' when 'auth.identities' then '{id}'
        else '{}' end,
      t);
  end loop;
end $$;

-- The rules that keep a later table from being forgotten by the reset.
select is_empty(
  $$ select n.nspname || '.' || c.relname
     from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
     where n.nspname in ('public', 'private') and c.relkind in ('r', 'p')
       -- The companies themselves; the run log, which a reset keeps; the record of the Stripe
       -- events, which names no company and which the reset empties itself; and the connected
       -- accounts of the subcontractors, which a reset keeps for the seed to use.
       and c.oid not in ('public.companies'::regclass, 'public.demo_runs'::regclass,
         'public.stripe_events'::regclass, 'private.connected_accounts'::regclass)
       and not exists (
         select 1 from pg_constraint k
         where k.conrelid = c.oid and k.contype = 'f' and k.confdeltype = 'c'
           and k.confrelid = 'public.companies'::regclass) $$,
  'every table of the project, bar the run log, the Stripe events and the connected accounts, '
    || 'goes with its company');

-- One subcontractor has a connected account, stored before the baseline as the setup script
-- would have: the seed puts it back after every reset.
delete from private.connected_accounts;
insert into private.connected_accounts (subcontractor_id, stripe_account_id)
values ('11111111-6666-4000-8000-000000000001', 'acct_fixtureSeeded');

-- The baseline: the seed on an emptied database.
delete from public.companies;
delete from auth.users
where raw_app_meta_data @> '{"demo": true}' or lower(email) like '%@example.com';
select private.seed_demo();
create temp table seeded as select * from pg_temp.state();

select results_eq(
  $$ select relation, total from seeded where relation like 'public.%' order by relation $$,
  $$ values ('public.companies', 2::bigint), ('public.deposits', 0),
       ('public.inbound_events', 0), ('public.inquiries', 16), ('public.job_files', 0),
       ('public.jobs', 16), ('public.memberships', 10), ('public.outbound_events', 0),
       ('public.outbox', 2), ('public.reply_drafts', 12), ('public.stripe_events', 0),
       ('public.subcontractors', 4) $$,
  'the seed is two companies with their people, inquiries, jobs, drafts, outbox and '
    || 'subcontractors, and no deposit');

select throws_ok('select private.seed_demo()', '23505', null,
  'seeding a database that holds the demo data fails');
select results_eq('select * from pg_temp.state()', 'select * from seeded',
  'the refused second seed changed nothing');

-- Who may reset
select ok(not has_function_privilege(r, 'public.reset_demo()', 'execute'),
  'the ' || r || ' role cannot execute reset_demo')
from unnest(array['anon', 'authenticated']) r;
select ok(has_function_privilege('service_role', 'public.reset_demo()', 'execute'),
  'the service role can execute reset_demo');
-- The API gives the service role 8 seconds a statement; it lifts that to what the function says.
select ok(
  (select proconfig @> array['statement_timeout=5min'] from pg_proc
   where oid = 'public.reset_demo()'::regprocedure),
  'reset_demo allows itself more time than the API gives a request');
select ok(not has_function_privilege(r, 'public.job_file_orphans()', 'execute'),
  'the ' || r || ' role cannot execute job_file_orphans')
from unnest(array['anon', 'authenticated']) r;
select ok(has_function_privilege('service_role', 'public.job_file_orphans()', 'execute'),
  'the service role can execute job_file_orphans');
select ok(not has_function_privilege(r, 'private.seed_demo()', 'execute'),
  'the ' || r || ' role cannot execute seed_demo')
from unnest(array['anon', 'authenticated', 'service_role']) r;

select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
select throws_ok('select public.reset_demo()', '42501', null,
  'an anonymous visitor is refused');
select throws_ok('select * from public.job_file_orphans()', '42501', null,
  'an anonymous visitor cannot list the files without a row');
reset role;
create function pg_temp.refused_as(company int, n int) returns text language plpgsql as $$
declare
  result text := 'no error';
begin
  perform pg_temp.claim(company, n);
  set local role authenticated;
  begin
    perform public.reset_demo();
  exception when others then
    result := sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return result;
end $$;
select is(pg_temp.refused_as(c, n), '42501', 'demo user ' || c || '/' || n || ' is refused')
from (values (1, 1), (1, 2), (2, 3), (2, 4)) who(c, n);

-- Functions start closed to other roles; these two are called while acting as a user.
grant execute on function pg_temp.seeded_user(int, int), pg_temp.row_id(int, int, int)
  to authenticated;

-- What visitors do. First the manager of Fixwell.
select pg_temp.claim(1, 2);
set local role authenticated;
insert into public.inquiries
  (company_id, source, service_type, customer_name, customer_email, message)
values (pg_temp.row_id(1, 0, 0), 'form', 'other', 'Visitor One', 'visitor@example.org', 'Hello.');
update public.inquiries set status = 'closed' where id = pg_temp.row_id(1, 1, 3);
-- Its job stays, without the inquiry.
delete from public.inquiries where id = pg_temp.row_id(1, 1, 4);
insert into public.jobs (company_id, title, service_type, address)
values (pg_temp.row_id(1, 0, 0), 'A visitor job', 'other', 'Somewhere');
select public.create_job_from_inquiry(pg_temp.row_id(1, 1, 1), 'From an inquiry', 'Somewhere');
select public.decide_reply_draft(pg_temp.row_id(1, 3, 1), 'approved', 'An edited reply.');
select public.decide_reply_draft(pg_temp.row_id(1, 3, 2), 'rejected', null, 'Not this one.');
delete from public.jobs where id = pg_temp.row_id(1, 2, 8);
update public.jobs
set status = 'assigned', assigned_to = pg_temp.seeded_user(1, 4), title = 'Renamed'
where id = pg_temp.row_id(1, 2, 5);
insert into public.job_files (id, company_id, job_id, object_path, original_name,
  content_type, size_bytes, uploaded_by)
values (pg_temp.row_id(1, 5, 9), pg_temp.row_id(1, 0, 0), pg_temp.row_id(1, 2, 1),
  pg_temp.row_id(1, 0, 0) || '/' || pg_temp.row_id(1, 2, 1) || '/' || pg_temp.row_id(1, 5, 9)
    || '.png',
  'visitor.png', 'image/png', 68, pg_temp.seeded_user(1, 2));
select public.run_isolation_check();
reset role;

-- A deposit, from a connected account to a paid job.
select pg_temp.claim(1, 2);
set local role authenticated;
select public.request_deposit(pg_temp.row_id(1, 2, 3), pg_temp.row_id(1, 6, 1), 15000);
reset role;
create temp table visitor_session as
select jsonb_build_object('id', 'cs_test_fixtureSeeded', 'payment_status', 'paid',
  'amount_total', 15000, 'currency', 'eur', 'client_reference_id', id,
  'metadata', jsonb_build_object('deposit_id', id)) as object
from public.deposits;
grant select on visitor_session to service_role;
set local role service_role;
select public.apply_stripe_event('evt_fixture_seeded', 'checkout.session.completed', null, false,
  (select object from visitor_session));
reset role;

-- A technician moves a job on.
select pg_temp.claim(1, 4);
set local role authenticated;
update public.jobs set status = 'in_progress', notes = 'Started.'
where id = pg_temp.row_id(1, 2, 1);
reset role;

-- An admin changes the team and the company.
select pg_temp.claim(1, 1);
set local role authenticated;
update public.memberships set role = 'dispatcher', display_name = 'Somebody Else'
where user_id = pg_temp.seeded_user(1, 5);
delete from public.memberships where user_id = pg_temp.seeded_user(1, 4);
update public.companies set name = 'Renamed Services' where id = pg_temp.row_id(1, 0, 0);
reset role;

-- The webhook delivers an event.
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
set local role service_role;
select * from public.ingest_inquiry_event('harbourline', gen_random_uuid(), 'inquiry.created',
  'website',
  '{"source": "form", "service_type": "plumbing", "customer_name": "Webhook Person",
    "customer_email": "webhook.person@example.com", "message": "Delivered."}',
  '{"name": "W*** P***"}');
reset role;
select set_config('request.jwt.claims', '', true);

-- What only the owner can do to the data: a demo user deleted, accounts that sign-up would have
-- made, a real account, another company, a renamed subcontractor, and what signing in leaves
-- behind.
update public.subcontractors set name = 'Renamed Plumbing'
where id = '11111111-6666-4000-8000-000000000001';
delete from auth.users where id = pg_temp.seeded_user(2, 5);
insert into auth.users (instance_id, id, aud, role, email)
values
  ('00000000-0000-0000-0000-000000000000', 'dddddddd-0000-4000-8000-000000000001',
   'authenticated', 'authenticated', 'Someone@Example.com'),
  ('00000000-0000-0000-0000-000000000000', 'dddddddd-0000-4000-8000-000000000002',
   'authenticated', 'authenticated', 'owner@fixwell.invalid');
insert into public.memberships (company_id, user_id, role, display_name)
values
  (pg_temp.row_id(1, 0, 0), 'dddddddd-0000-4000-8000-000000000001', 'dispatcher', 'Someone'),
  (pg_temp.row_id(1, 0, 0), 'dddddddd-0000-4000-8000-000000000002', 'admin', 'Real Owner');
insert into public.companies (id, name, slug)
values ('eeeeeeee-0000-4000-8000-000000000000', 'Visitor Company', 'visitor-company');
insert into auth.sessions (id, user_id)
values (gen_random_uuid(), pg_temp.seeded_user(1, 2));
insert into auth.flow_state (id, user_id, provider_type, authentication_method)
values (gen_random_uuid(), pg_temp.seeded_user(1, 2), 'email', 'recovery');
insert into auth.audit_log_entries (instance_id, id, payload, created_at)
select '00000000-0000-0000-0000-000000000000', gen_random_uuid(),
  json_build_object('actor_id', actor, 'actor_username', 'someone'), now()
from unnest(array[pg_temp.seeded_user(1, 2), 'dddddddd-0000-4000-8000-000000000002']) actor;

select set_eq(
  $$ select s.relation from pg_temp.state() s join seeded b using (relation)
     where s.digest <> b.digest $$,
  array['public.companies', 'public.memberships', 'public.inquiries', 'public.jobs',
    'public.reply_drafts', 'public.outbox', 'public.inbound_events', 'public.job_files',
    'public.subcontractors', 'public.deposits', 'public.stripe_events',
    'public.outbound_events', 'private.isolation_checks', 'auth.users', 'auth.identities',
    'auth.sessions'],
  'the visitors changed every table that is compared');

-- Stored files do not stand in the way: emptying the bucket is not the database's to do, and an
-- upload that arrives at any moment must not hold the reset off. One file has a row, two have
-- none.
insert into storage.objects (bucket_id, name)
select 'job-files', object_path from public.job_files;
insert into storage.objects (bucket_id, name)
values ('job-files', 'left/over/file.png'),
  ('job-files', pg_temp.row_id(1, 0, 0) || '/' || pg_temp.row_id(1, 2, 1) || '/stray.png');
-- An object of another bucket is none of its business.
insert into storage.buckets (id, name) values ('other-bucket', 'other-bucket');
insert into storage.objects (bucket_id, name) values ('other-bucket', 'keep.png');

create temp table visitor_file as select object_path from public.job_files;
grant select on visitor_file to service_role;
set local role service_role;
select bag_eq(
  'select * from public.job_file_orphans()',
  $$ values ('left/over/file.png'),
       ('11111111-0000-4000-8000-000000000000/11111111-2222-4000-8000-000000000001/stray.png') $$,
  'the files without a row are listed, and no other');
reset role;

-- The reset, as the server calls it.
create temp table runs_before as select count(*) as total from public.demo_runs;
select ok((select total > 0 from runs_before), 'the visitors left runs in the log');
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
set local role service_role;
create temp table first_reset as select public.reset_demo() as counts;
reset role;
select set_config('request.jwt.claims', '', true);

select is(
  (select counts from first_reset),
  '{"companies": 2, "users": 10, "inquiries": 16, "jobs": 16, "drafts": 12}'::jsonb,
  'it answers with what is there now, stored files or not');
select is((select count(*)::int from storage.objects where bucket_id = 'job-files'), 3,
  'the stored files are left for the caller to remove');
set local role service_role;
select bag_eq(
  'select * from public.job_file_orphans()',
  $$ select object_path from visitor_file
     union all values ('left/over/file.png'),
       ('11111111-0000-4000-8000-000000000000/11111111-2222-4000-8000-000000000001/stray.png') $$,
  'after a reset every stored file is one without a row');
reset role;

-- The real account is the one thing that stays.
select is(
  (select count(*)::int from auth.users where id = 'dddddddd-0000-4000-8000-000000000002'), 1,
  'a user who is neither demo nor @example.com is not touched');
select is(
  (select count(*)::int from auth.users where id = 'dddddddd-0000-4000-8000-000000000001'), 0,
  'an @example.com user is removed, whatever the case of the address');
select is(
  (select count(*)::int from public.memberships
   where user_id = 'dddddddd-0000-4000-8000-000000000002'), 0,
  'its membership went with the company');
select results_eq(
  $$ select (payload ->> 'actor_id')::uuid from auth.audit_log_entries
     where payload ->> 'actor_username' = 'someone' $$,
  array['dddddddd-0000-4000-8000-000000000002'::uuid],
  'the auth log loses the entries of the removed users only');
select is((select count(*)::int from auth.flow_state
  where user_id = pg_temp.seeded_user(1, 2)), 0,
  'pending auth flows of the removed users are gone');
select is((select count(*)::int from storage.objects where bucket_id = 'other-bucket'), 1,
  'objects of other buckets stay');
delete from auth.users where id = 'dddddddd-0000-4000-8000-000000000002';

select results_eq('select * from pg_temp.state()', 'select * from seeded',
  'every table is exactly the seed again');
select is(
  (select count(*) from public.demo_runs), (select total from runs_before),
  'the run log survives, and neither the reset nor the seed adds to it');

-- The published logins work again, the admins stay locked.
select is(
  (select count(*)::int from auth.users u
   where u.id in (select pg_temp.seeded_user(c, n) from generate_series(1, 2) c,
       generate_series(2, 5) n)
     and u.encrypted_password = extensions.crypt('northbay-demo-login', u.encrypted_password)),
  8, 'managers, dispatchers and technicians have their fixed ids and the published password');
select is(
  (select count(*)::int from auth.users u
   where u.id in (pg_temp.seeded_user(1, 1), pg_temp.seeded_user(2, 1))
     and u.encrypted_password <> extensions.crypt('northbay-demo-login', u.encrypted_password)),
  2, 'the admins keep a password nobody knows');
select is(
  (select count(*)::int from auth.users where raw_app_meta_data @> '{"demo": true}'), 10,
  'all ten accounts are marked demo again, which freezes them');

-- A second reset
set local role service_role;
select is(public.reset_demo(), (select counts from first_reset),
  'a second reset in a row answers the same');
reset role;
select results_eq('select * from pg_temp.state()', 'select * from seeded',
  'and leaves the same state');

-- The reset keeps quiet only for itself: what happens next is logged again.
select is(
  (select count(*) from public.demo_runs), (select total from runs_before),
  'still nothing new in the log');
create temp table last_run as select max(id) as id from public.demo_runs;
update public.jobs set notes = 'After the reset.' where id = pg_temp.row_id(1, 2, 1);
select results_eq(
  $$ select skill from public.demo_runs where id > (select id from last_run) $$,
  array['supabase-realtime'],
  'a job changed after a reset is logged again');

-- The most that visitors can pile up: both companies at their caps of 300 inquiries and 300 jobs
-- and with 60 files each, every new inquiry with an approved draft and its queued reply.
delete from storage.objects where bucket_id = 'job-files';

insert into public.inquiries
  (company_id, source, service_type, customer_name, customer_email, message)
select c.id, 'form', 'other', 'Flood ' || n, 'flood@example.com', repeat('m', 5000)
from public.companies c,
  lateral generate_series(
    (select count(*) from public.inquiries i where i.company_id = c.id) + 1, 300) n;
insert into public.jobs (company_id, title, service_type, address, notes)
select c.id, 'Flood ' || n, 'other', 'Somewhere', repeat('n', 5000)
from public.companies c,
  lateral generate_series(
    (select count(*) from public.jobs j where j.company_id = c.id) + 1, 300) n;
insert into public.job_files (id, company_id, job_id, object_path, original_name,
  content_type, size_bytes, uploaded_by)
select f.id, f.company_id, f.job_id, f.company_id || '/' || f.job_id || '/' || f.id || '.png',
  'flood.png', 'image/png', 68, f.uploader
from (
  select gen_random_uuid() as id, j.company_id, j.id as job_id,
    pg_temp.seeded_user(case when j.company_id = pg_temp.row_id(1, 0, 0) then 1 else 2 end, 2)
      as uploader
  from (
    select company_id, id, row_number() over (partition by company_id order by id) as k
    from public.jobs
  ) j, generate_series(1, 10) n
  where j.k <= 6
) f;
insert into public.reply_drafts
  (company_id, inquiry_id, origin, body, status, final_body, decided_at)
select i.company_id, i.id, 'fixture', 'A draft.', 'approved', 'A reply.', now()
from public.inquiries i where i.customer_name like 'Flood %';
insert into public.outbox (company_id, draft_id, to_email, body)
select d.company_id, d.id, 'flood@example.com', d.final_body
from public.reply_drafts d join public.inquiries i on i.id = d.inquiry_id
where i.customer_name like 'Flood %';

select results_eq(
  $$ select relation, total from pg_temp.state()
     where relation in ('public.inquiries', 'public.jobs', 'public.job_files') order by 1 $$,
  $$ values ('public.inquiries', 600::bigint), ('public.job_files', 120), ('public.jobs', 600) $$,
  'both companies are full');
set local role service_role;
select lives_ok('select public.reset_demo()', 'a full demo is still reset');
reset role;
select results_eq('select * from pg_temp.state()', 'select * from seeded',
  'and is the seed again');

select * from finish();
rollback;
