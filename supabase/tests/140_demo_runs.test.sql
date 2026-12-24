-- The run log: what each feature did, in text the database composes from enums, counts, sizes
-- and masked names. Anyone reads it through demo_runs_for, nobody writes it through the API,
-- and a failure to write it never fails the work it describes.
begin;
select plan(230);

-- Only the two companies of the fixture, so that "the other company" is known, and an empty
-- log. All of it is rolled back.
select set_config('storage.allow_delete_query', 'true', true);
delete from storage.objects where bucket_id = 'job-files';
delete from public.companies;
delete from auth.users
where raw_app_meta_data @> '{"demo": true}' or lower(email) like '%@example.com';
select tests.create_fixture();
delete from public.demo_runs;

-- What the log holds, oldest first.
create function pg_temp.log()
returns table (skill text, input text, output text, result text)
language sql as $$
  select d.skill, d.input, d.output, d.result from public.demo_runs d order by d.id
$$;

-- The rows `statement` returns to the service role, or 'error <sqlstate>'.
create function pg_temp.as_server(statement text) returns text language plpgsql as $$
declare
  result text;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  begin
    execute format('select count(*)::text from (%s) r', statement) into result;
  exception when others then
    result := 'error ' || sqlstate;
  end;
  -- Not tests.logout(): the service role has no right to use that schema.
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return result;
end $$;

-- Runs `statement` as `label`: 'ok', or 'error <sqlstate>'.
create function pg_temp.as_user(label text, statement text) returns text language sql as $$
  select tests.effect(label, statement, 'select ''ok''::text')
$$;

-- A delivery of the webhook. `duration` null leaves the parameter out.
create function pg_temp.delivery(
  event_id uuid,
  name text default 'Jamie Fixture',
  service text default 'plumbing',
  duration int default null
) returns text language sql as $$
  select format(
    'select * from public.ingest_inquiry_event(%L, %L, %L, %L, %L, %L%s)',
    'test-company-a', event_id, 'inquiry.created', 'website',
    jsonb_build_object('source', 'form', 'service_type', service, 'customer_name', name,
      'customer_email', 'jamie.fixture@example.com', 'customer_phone', '555-0142',
      'message', 'The washing machine stops halfway.'),
    '{"name": "J*** F***"}',
    case when duration is not null then ', p_duration_ms => ' || duration end)
$$;

create function pg_temp.form_inquiry(co text, service text) returns text language sql as $$
  select format(
    'insert into public.inquiries
       (company_id, source, service_type, customer_name, customer_email, message)
     values (%L, ''form'', %L, ''Morgan Caller'', ''morgan.caller@example.com'',
       ''Please call me back.'')',
    tests.company(co), service)
$$;

-- A pending draft on a fixture inquiry, written by the owner.
create function pg_temp.draft(inquiry text, body text) returns uuid language sql as $$
  select private.create_reply_draft(tests.company(left(inquiry, 1)), tests.inquiry(inquiry),
    'fixture', body)
$$;

create function pg_temp.decide(draft uuid, decision text, final text, note text default null)
returns text language sql as $$
  select format('select public.decide_reply_draft(%L, %L, %L, %L)', draft, decision, final, note)
$$;

create function pg_temp.file_row(
  job text, uploader text, size int, type text, ext text, n int
) returns text language sql as $$
  select format(
    'insert into public.job_files (id, company_id, job_id, object_path, original_name,
       content_type, size_bytes, uploaded_by)
     values (%L, %L, %L, %L, %L, %L, %L, %L)',
    f.id, tests.company(left(job, 1)), tests.job(job),
    tests.company(left(job, 1)) || '/' || tests.job(job) || '/' || f.id || '.' || ext,
    'kitchen-of-robin-sample.' || ext, type, size, tests.uid(uploader))
  from (select ('ffffffff-5555-4000-8000-' || lpad(n::text, 12, '0'))::uuid as id) f
$$;

-- The isolation check as `label`: what it answers, or "error <sqlstate>" as a JSON string.
create function pg_temp.check_as(label text) returns jsonb
language plpgsql as $$
declare
  result jsonb;
begin
  if label = 'anon' then perform tests.login_anon(); else perform tests.login_as(label); end if;
  begin
    result := public.run_isolation_check();
  exception when others then
    result := to_jsonb('error ' || sqlstate);
  end;
  perform tests.logout();
  return result;
end $$;

-- What a company's check has to answer: its own rows as the owner counts them, none of others.
create function pg_temp.truth(co text) returns jsonb language sql as $$
  select jsonb_build_object(
    'own', jsonb_build_object(
      'inquiries',
        (select count(*) from public.inquiries where company_id = tests.company(co)),
      'jobs', (select count(*) from public.jobs where company_id = tests.company(co)),
      'drafts',
        (select count(*) from public.reply_drafts where company_id = tests.company(co))),
    'other', '{"inquiries": 0, "jobs": 0, "drafts": 0}'::jsonb)
$$;

-- Lets the next check of every company through.
create function pg_temp.forget_checks(age interval default null) returns void
language plpgsql as $$
begin
  if age is null then
    delete from private.isolation_checks;
  else
    update private.isolation_checks set checked_at = now() - age;
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------
-- The table
-- ---------------------------------------------------------------------------------------------

select columns_are('public', 'demo_runs',
  array['id', 'skill', 'at', 'input', 'output', 'duration_ms', 'result'],
  'the run log has these columns');
select has_index('public'::name, 'demo_runs'::name, 'demo_runs_skill_at_idx'::name,
  'the log has an index on skill and time');
select ok((select relrowsecurity from pg_class where oid = 'public.demo_runs'::regclass),
  'row-level security is on');
select table_privs_are('public', 'demo_runs', r, array[]::text[],
  'the ' || r || ' role holds nothing on the log')
from unnest(array['anon', 'authenticated']) r;
select table_privs_are('public', 'demo_runs', 'service_role', array['SELECT'],
  'the service role may only read the log');
select throws_ok(
  format('insert into public.demo_runs (skill, input, output, duration_ms, result)
          values (%L, %L, %L, %s, %L)', v.skill, v.input, v.output, v.duration, v.result),
  '23514', null, 'the table refuses ' || v.what)
from (values
  ('a skill that is not a slug', 'Not A Slug', 'i', 'o', 0, 'ok'),
  ('an input over 500 characters', 'x', repeat('i', 501), 'o', 0, 'ok'),
  ('an output over 500 characters', 'x', 'i', repeat('o', 501), 0, 'ok'),
  ('a negative duration', 'x', 'i', 'o', -1, 'ok'),
  ('another result', 'x', 'i', 'o', 0, 'maybe')
) v(what, skill, input, output, duration, result);

-- ---------------------------------------------------------------------------------------------
-- Masking
-- ---------------------------------------------------------------------------------------------

select is(private.mask_name(v.name), v.masked, 'the name ' || v.what || ' is masked')
from (values
  ('of two words', 'Avery Pemberton', 'A*** P***'),
  ('of one word', 'Cher', 'C***'),
  ('in lower case', 'avery pemberton', 'A*** P***'),
  ('that is null', null, '***'),
  ('that is empty', '', '***'),
  ('that is blank', E' \t\n ', '***'),
  ('with stray spaces', E'  Ana \t\n  Lima  ', 'A*** L***'),
  ('of seven words', 'Aa Bb Cc Dd Ee Ff Gg', 'A*** B***'),
  ('that spells a word one letter at a time', 'h a c k e d', 'H*** A***'),
  ('with accents', 'Élodie Ñandú', '*** ***'),
  ('in another script', 'Anna Петрова', 'A*** ***'),
  ('that is digits', '1 2 3 4 5', '*** ***'),
  ('that is an email address', 'x@example.com', 'X***'),
  ('written as markup', '<b>Bo</b>', '***'),
  ('that is a phone number', '555-0110', '***'),
  ('with a number in it', 'Unit 7 Holdings', 'U*** ***')
) v(what, name, masked);

select ok(
  not has_function_privilege(r, f, 'execute'),
  'the ' || r || ' role cannot execute ' || f)
from unnest(array['anon', 'authenticated', 'service_role']) r,
     unnest(array['private.mask_name(text)',
       'private.log_demo_run(text,text,text,integer,text)']) f;

-- ---------------------------------------------------------------------------------------------
-- Webhook ingestion: supabase-edge-functions
-- ---------------------------------------------------------------------------------------------

select has_function('public', 'ingest_inquiry_event',
  array['text', 'uuid', 'text', 'text', 'jsonb', 'jsonb', 'integer'],
  'ingestion takes an optional duration');
select is(
  (select count(*)::int from pg_proc
   where pronamespace = 'public'::regnamespace and proname = 'ingest_inquiry_event'),
  1, 'there is one ingest_inquiry_event, so a call with six arguments is not ambiguous');

create temp table event as select gen_random_uuid() as id;
grant select on event to service_role;

select is(pg_temp.as_server(pg_temp.delivery((select id from event))), '1',
  'a new event is ingested');
select results_eq('select * from pg_temp.log()',
  $$ values ('supabase-edge-functions', 'inquiry.created from J*** F*** (plumbing)',
    'accepted: inquiry created with a sample draft', 'ok') $$,
  'a new event is one run, and its inquiry is not one through the form');
select ok((select duration_ms between 0 and 60000 from public.demo_runs),
  'without a measured duration it is the time of the statement');
delete from public.demo_runs;

select is(pg_temp.as_server(
    pg_temp.delivery((select id from event), 'Another Person', 'electrical', 1234)), '1',
  'the same event is delivered again');
select results_eq('select * from pg_temp.log()',
  $$ values ('supabase-edge-functions', 'inquiry.created from J*** F*** (plumbing)',
    'duplicate: returned the stored inquiry', 'ok') $$,
  'a duplicate is one run that describes the stored inquiry, not the payload');
select is((select duration_ms from public.demo_runs), 1234, 'the measured duration is kept');
delete from public.demo_runs;

select is(pg_temp.as_server(
    pg_temp.delivery((select id from event), 'x', 'not a service', -5)), '1',
  'a duplicate with a nonsense payload is still answered');
select is((select duration_ms from public.demo_runs), 0, 'a negative duration is logged as 0');
delete from public.demo_runs;

delete from public.inquiries
where id = (select inquiry_id from public.inbound_events where id = (select id from event));
delete from public.demo_runs;
select is(pg_temp.as_server(pg_temp.delivery((select id from event))), '1',
  'a late retry of a deleted inquiry is answered');
select results_eq('select * from pg_temp.log()',
  $$ values ('supabase-edge-functions', 'inquiry.created from ***',
    'duplicate: returned the stored inquiry', 'ok') $$,
  'and says nothing about an inquiry that is gone');
delete from public.demo_runs;

select is(pg_temp.as_server(pg_temp.delivery(gen_random_uuid(), 'Jamie', 'gardening')),
  'error 22P02', 'a refused event fails');
select is_empty('select * from pg_temp.log()', 'and is not a run');

-- ---------------------------------------------------------------------------------------------
-- The form and the job made from it: nextjs-supabase-app
-- ---------------------------------------------------------------------------------------------

select is(pg_temp.as_user('a_dispatcher', pg_temp.form_inquiry('a', 'electrical')), 'ok',
  'a dispatcher enters an inquiry, after ingestion in the same transaction');
select results_eq('select * from pg_temp.log()',
  $$ values ('nextjs-supabase-app', 'new inquiry entered by staff (electrical)',
    'stored for the caller''s company', 'ok') $$,
  'an inquiry entered by staff is one run');
delete from public.demo_runs;

select is(pg_temp.as_user('outsider', pg_temp.form_inquiry('a', 'electrical')), 'error 42501',
  'an outsider cannot enter one');
select is_empty('select * from pg_temp.log()', 'and no run comes of it');

select is(pg_temp.as_user('a_manager', format(
    'select public.create_job_from_inquiry(%L, %L, %L)',
    tests.inquiry('a1'), 'A secret title', '9 Hidden Way, Northbay')), 'ok',
  'a manager makes a job from an inquiry');
select results_eq('select * from pg_temp.log() order by skill',
  $$ values ('nextjs-supabase-app', 'job created from an inquiry (plumbing)',
      'stored for the caller''s company', 'ok'),
    ('supabase-realtime', 'job INSERT, status scheduled',
      'signal sent on the company''s private channel', 'ok') $$,
  'that is one run of the app and one of the realtime signal');
delete from public.demo_runs;

-- ---------------------------------------------------------------------------------------------
-- Job changes: supabase-realtime
-- ---------------------------------------------------------------------------------------------

create temp table change (step int, label text, statement text, input text);
insert into change values
  (1, 'a_dispatcher', format(
    'insert into public.jobs (id, company_id, title, service_type, address)
     values (%L, %L, %L, %L, %L)',
    'ffffffff-2222-4000-8000-000000000001', tests.company('a'), 'Quiet title', 'other',
    '10 Hidden Way, Northbay'),
    'job INSERT, status scheduled'),
  (2, 'a_dispatcher', format(
    'update public.jobs set status = %L, assigned_to = %L where id = %L', 'assigned',
    tests.uid('a_tech1'), 'ffffffff-2222-4000-8000-000000000001'),
    'job UPDATE, status scheduled → assigned'),
  (3, 'a_tech1', format('update public.jobs set notes = %L where id = %L', 'Private note.',
    'ffffffff-2222-4000-8000-000000000001'),
    'job UPDATE, status assigned'),
  (4, 'a_tech1', format('update public.jobs set status = %L where id = %L', 'in_progress',
    'ffffffff-2222-4000-8000-000000000001'),
    'job UPDATE, status assigned → in_progress'),
  (5, 'a_manager', format('delete from public.jobs where id = %L',
    'ffffffff-2222-4000-8000-000000000001'),
    'job DELETE');

select is(pg_temp.as_user(c.label, c.statement), 'ok', 'job change ' || c.step || ' is made')
from (select * from change order by step) c;
select results_eq('select * from pg_temp.log()',
  $$ select 'supabase-realtime', input, 'signal sent on the company''s private channel', 'ok'
     from change order by step $$,
  'every job change is one run that names the operation and the status only');
delete from public.demo_runs;

-- ---------------------------------------------------------------------------------------------
-- Decisions: human-approval-queue
-- ---------------------------------------------------------------------------------------------

create temp table decided (key text primary key, draft uuid);
insert into decided values
  ('edited', pg_temp.draft('a1', repeat('d', 412))),
  ('as drafted', pg_temp.draft('a2', E'Hello,\n\nWe will call.')),
  ('rejected', pg_temp.draft('b1', 'A short draft.')),
  ('by an admin', pg_temp.draft('b2', 'Another draft.'));
grant select on decided to authenticated;

select is(pg_temp.as_user('a_manager', pg_temp.decide(
    (select draft from decided where key = 'edited'), 'approved', 'Rewritten by hand.')), 'ok',
  'a manager approves an edited text');
select results_eq('select * from pg_temp.log()',
  $$ values ('human-approval-queue', 'draft for R*** S*** (plumbing), 412 characters',
    'approved by a manager, edited', 'ok') $$,
  'an approval with an edit is one run');
delete from public.demo_runs;

select is(pg_temp.as_user('a_manager', pg_temp.decide(
    (select draft from decided where key = 'as drafted'), 'approved',
    E'Hello,\r\n\r\nWe will call.\r\n')), 'ok',
  'a manager approves the drafted text, with the line ends of a browser');
select results_eq('select * from pg_temp.log()',
  $$ values ('human-approval-queue', 'draft for K*** P*** (electrical), 21 characters',
    'approved by a manager, as drafted', 'ok') $$,
  'that is not an edit');
delete from public.demo_runs;

select is(pg_temp.as_user('b_manager', pg_temp.decide(
    (select draft from decided where key = 'rejected'), 'rejected', null, 'Out of date.')),
  'ok', 'a manager rejects a draft');
select results_eq('select * from pg_temp.log()',
  $$ values ('human-approval-queue', 'draft for R*** S*** (plumbing), 14 characters',
    'rejected with a note', 'ok') $$,
  'a rejection is one run without the note');
delete from public.demo_runs;

select is(pg_temp.as_user('b_admin', pg_temp.decide(
    (select draft from decided where key = 'by an admin'), 'approved', null)), 'ok',
  'an admin approves a draft');
select results_eq('select output from pg_temp.log()',
  array['approved by an admin, as drafted'], 'the run names the role of who decided');
delete from public.demo_runs;

select is(pg_temp.as_user('a_manager', pg_temp.decide(
    (select draft from decided where key = 'edited'), 'approved', null)), 'error 23514',
  'a decided draft cannot be decided again');
select is(pg_temp.as_user('a_dispatcher', pg_temp.decide(
    (select draft from decided where key = 'edited'), 'approved', null)), 'ok',
  'a dispatcher is answered nothing');
select is_empty('select * from pg_temp.log()', 'neither is a run');

-- ---------------------------------------------------------------------------------------------
-- Files: supabase-auth-storage
-- ---------------------------------------------------------------------------------------------

create temp table upload (step int, label text, statement text, input text);
insert into upload values
  (1, 'a_dispatcher', pg_temp.file_row('a_tech1', 'a_dispatcher', 12000, 'image/png', 'png', 1),
    'image/png, 12 kB, attached by a dispatcher'),
  (2, 'a_tech1', pg_temp.file_row('a_tech1', 'a_tech1', 68, 'image/jpeg', 'jpg', 2),
    'image/jpeg, 1 kB, attached by a technician'),
  (3, 'a_manager', pg_temp.file_row('a_tech2', 'a_manager', 5242880, 'application/pdf', 'pdf', 3),
    'application/pdf, 5243 kB, attached by a manager'),
  (4, 'a_admin', pg_temp.file_row('a_open', 'a_admin', 2500, 'image/webp', 'webp', 4),
    'image/webp, 3 kB, attached by an admin');

select is(pg_temp.as_user(u.label, u.statement), 'ok', 'file ' || u.step || ' is attached')
from (select * from upload order by step) u;
select results_eq('select * from pg_temp.log()',
  $$ select 'supabase-auth-storage', input,
       'file registered; upload authorised for the private bucket', 'ok'
     from upload order by step $$,
  'every attached file is one run with its type, size and role, and no name');
delete from public.demo_runs;

-- ---------------------------------------------------------------------------------------------
-- Stripe events: stripe-connect-payouts (every event and status is in 160_deposits)
-- ---------------------------------------------------------------------------------------------

insert into public.subcontractors (id, company_id, name, service_type, stripe_account_id)
values ('ffffffff-6666-4000-8000-000000000001', tests.company('a'), 'Alder Pipework',
  'plumbing', 'acct_fixtureA');

-- An event about the Checkout Session of the deposit on a job, stamped as the server does it.
create function pg_temp.stripe(event_id text, type text, job text) returns text
language sql as $$
  select format('select public.apply_stripe_event(%L, %L, null, false, %L)', event_id, type,
    jsonb_build_object('id', 'cs_test_' || replace(job, '_', ''), 'payment_status', 'paid',
      'amount_total', 15000, 'currency', 'eur', 'client_reference_id', d.id,
      'metadata', jsonb_build_object('deposit_id', d.id)))
  from public.deposits d where d.job_id = tests.job(job)
$$;

create function pg_temp.request(job text) returns text language sql as $$
  select format('select public.request_deposit(%L, %L, 15000)',
    tests.job(job), 'ffffffff-6666-4000-8000-000000000001')
$$;

select is(pg_temp.as_user('a_manager', pg_temp.request('a_tech1')), 'ok',
  'a manager requests a deposit');
select is_empty('select * from pg_temp.log()', 'which is not a run');
select is(pg_temp.as_server(
    pg_temp.stripe('evt_fixture_1', 'checkout.session.completed', 'a_tech1')), '1',
  'Stripe reports the payment');
select results_eq('select * from pg_temp.log()',
  $$ values ('stripe-connect-payouts', 'checkout.session.completed, 150.00 EUR',
    'deposit marked paid; payout held', 'ok') $$,
  'that is one run with the type and the amount, and no id or name');
delete from public.demo_runs;

select is(pg_temp.as_server(
    pg_temp.stripe('evt_fixture_1', 'checkout.session.completed', 'a_tech1')), '1',
  'the same event again');
select is(pg_temp.as_server(
    pg_temp.stripe('evt_fixture_2', 'payout.created', 'a_tech1')), '1',
  'and an event of a type that is not handled');
select is_empty('select * from pg_temp.log()', 'neither is a run');

select is(pg_temp.as_user('a_manager', pg_temp.request('a_tech2')), 'ok',
  'a second deposit waits for its payment');

-- ---------------------------------------------------------------------------------------------
-- One statement, one run, however many rows it touches
-- ---------------------------------------------------------------------------------------------

-- The signals sent on the channel of company A.
create function pg_temp.signals() returns bigint language sql as $$
  select count(*) from realtime.messages
  where topic = 'company:' || tests.company('a') || ':jobs' and event = 'job_changed'
$$;
create temp table signals_before as select pg_temp.signals() as total;

create temp table bulk (step int, statement text, input text);
insert into bulk values
  (1, format(
    'insert into public.jobs (company_id, title, service_type, address)
     select %L, ''Bulk '' || n, ''other'', ''11 Hidden Way, Northbay''
     from generate_series(1, 200) n', tests.company('a')),
    '200 jobs inserted'),
  (2, 'update public.jobs set notes = ''Private note.'' where title like ''Bulk %''',
    '200 jobs updated'),
  (3, 'delete from public.jobs where title like ''Bulk %''', '200 jobs deleted');

select is(pg_temp.as_user('a_manager', b.statement), 'ok', 'bulk change ' || b.step || ' is made')
from (select * from bulk order by step) b;
select results_eq('select * from pg_temp.log()',
  $$ select 'supabase-realtime', input, 'signal sent on the company''s private channel', 'ok'
     from bulk order by step $$,
  'a statement that touches 200 jobs is one run that says how many');
select is(pg_temp.signals() - (select total from signals_before), 600::bigint,
  'and every job still has its own signal');
delete from public.demo_runs;

select is(pg_temp.as_user('a_manager', s), 'ok', 'a statement that touches no row runs')
from unnest(array[
  'update public.jobs set notes = ''x'' where false',
  'delete from public.jobs where false',
  'insert into public.inquiries (company_id, source, service_type, customer_name, message)
     select company_id, source, service_type, customer_name, message
     from public.inquiries where false']) s;
select is_empty('select * from pg_temp.log()', 'and logs nothing');

-- Five jobs, three of them made from an inquiry.
select is(pg_temp.as_user('a_manager', format(
    'insert into public.jobs (company_id, inquiry_id, title, service_type, address)
     select %L, case when n <= 3 then %L::uuid end, ''Some '' || n, ''other'', ''Somewhere''
     from generate_series(1, 5) n', tests.company('a'), tests.inquiry('a1'))), 'ok',
  'five jobs in one statement, three from an inquiry');
select results_eq('select skill, input from pg_temp.log() order by skill',
  $$ values ('nextjs-supabase-app', '3 jobs created from inquiries'),
    ('supabase-realtime', '5 jobs inserted') $$,
  'the app and the signal each log one run');
delete from public.demo_runs;

select is(pg_temp.as_user('a_manager', format(
    'insert into public.jobs (company_id, inquiry_id, title, service_type, address)
     select %L, case when n = 1 then %L::uuid end, ''Pair '' || n, ''cleaning'', ''Somewhere''
     from generate_series(1, 2) n', tests.company('a'), tests.inquiry('a1'))), 'ok',
  'two jobs, one of them from an inquiry');
select results_eq(
  $$ select input from pg_temp.log() where skill = 'nextjs-supabase-app' $$,
  array['job created from an inquiry (cleaning)'],
  'a single job from an inquiry is described as before');
delete from public.demo_runs;

select is(pg_temp.as_user('a_manager', format(
    'insert into public.inquiries (company_id, source, service_type, customer_name, message)
     select %L, ''phone'', ''cleaning'', ''Caller '' || n, ''Call back.''
     from generate_series(1, 8) n', tests.company('a'))), 'ok',
  'eight inquiries in one statement');
select results_eq('select * from pg_temp.log()',
  $$ values ('nextjs-supabase-app', '8 inquiries entered by staff',
    'stored for the caller''s company', 'ok') $$,
  'are one run that says how many');
delete from public.demo_runs;

select is(pg_temp.as_user('a_manager', format(
    'insert into public.job_files (id, company_id, job_id, object_path, original_name,
       content_type, size_bytes, uploaded_by)
     select f.id, %1$L, %2$L, %1$L || ''/'' || %2$L || ''/'' || f.id || ''.png'', ''a.png'',
       ''image/png'', 68, %3$L
     from (select gen_random_uuid() as id from generate_series(1, 5)) f',
    tests.company('a'), tests.job('a_open'), tests.uid('a_manager'))), 'ok',
  'five files in one statement');
select results_eq('select * from pg_temp.log()',
  $$ values ('supabase-auth-storage', '5 files registered',
    'file registered; upload authorised for the private bucket', 'ok') $$,
  'are one run that says how many');
delete from public.demo_runs;

-- ---------------------------------------------------------------------------------------------
-- At most 20 runs of a skill a minute
-- ---------------------------------------------------------------------------------------------

select is(pg_temp.as_user('a_manager', format(
    $f$ do $do$ begin
          for n in 1..30 loop
            insert into public.jobs (company_id, title, service_type, address)
            values (%L, 'Rate ' || n, 'other', 'Somewhere');
          end loop;
        end $do$ $f$, tests.company('a'))), 'ok',
  '30 single-row statements inside a minute');
select is((select count(*)::int from public.demo_runs where skill = 'supabase-realtime'), 20,
  'write 20 runs');
select is((select count(*)::int from public.jobs where title like 'Rate %'), 30,
  'and all 30 jobs are there');
select private.log_demo_run('quiet-skill', 'i', 'o', 0, 'ok');
select is((select count(*)::int from public.demo_runs where skill = 'quiet-skill'), 1,
  'one skill at its limit does not silence another');
update public.demo_runs set at = now() - interval '59 seconds';
update public.jobs set notes = 'Later.' where title = 'Rate 1';
select is((select count(*)::int from public.demo_runs where skill = 'supabase-realtime'), 20,
  'runs of the last 60 seconds count against the limit');
update public.demo_runs set at = now() - interval '61 seconds';
update public.jobs set notes = 'Much later.' where title = 'Rate 1';
select is((select count(*)::int from public.demo_runs where skill = 'supabase-realtime'), 21,
  'older ones do not');
delete from public.demo_runs;

select private.log_demo_run('slow-skill', 'i', 'o', 2147483647, 'ok');
select is((select duration_ms from public.demo_runs), 600000, 'a duration is at most 10 minutes');
delete from public.demo_runs;

-- ---------------------------------------------------------------------------------------------
-- The isolation check: supabase-rls
-- ---------------------------------------------------------------------------------------------

select hasnt_function('public', 'log_isolation_check',
  'no function takes counts from the caller');
select has_function('public', 'run_isolation_check', array[]::text[],
  'public.run_isolation_check() exists');
select is(
  (select count(*)::int from pg_proc
   where proname = 'run_isolation_check' and pronargs > 0),
  0, 'the caller passes nothing, not even a duration');
select ok(
  (select not prosecdef and proconfig = array['search_path=""'] from pg_proc
   where oid = 'public.run_isolation_check()'::regprocedure),
  'it runs with the rights of its caller and has an empty search_path');
select is(
  (select proowner::regrole::text from pg_proc
   where oid = 'private.run_isolation_check()'::regprocedure),
  'isolation_probe',
  'the counting behind it runs as a role that row-level security binds like the caller');
select ok(has_function_privilege('authenticated', 'public.run_isolation_check()',
    'execute'), 'signed-in users may call it');
select ok(
  not has_function_privilege(r, 'public.run_isolation_check()', 'execute'),
  'the ' || r || ' role may not call it')
from unnest(array['anon', 'service_role']) r;
select ok(not has_function_privilege(r, f, 'execute'),
  'the ' || r || ' role cannot execute ' || f)
from unnest(array['anon', 'authenticated', 'service_role']) r,
     unnest(array['private.log_isolation_result(uuid,public.member_role,jsonb)',
       'private.other_company_ids()']) f;

select is(pg_temp.check_as(w), '"error 42501"'::jsonb, tests.who(w) || ' cannot run a check')
from unnest(array['anon', 'outsider', 'a_dispatcher', 'a_tech1', 'b_tech2']) w;
select is_empty('select * from pg_temp.log()', 'nothing refused is logged');

-- The oldest membership decides, as in the app.
insert into public.memberships (company_id, user_id, role, display_name, created_at)
values
  (tests.company('b'), tests.uid('a_dispatcher'), 'manager', 'Later', now() + interval '1 day'),
  (tests.company('b'), tests.uid('a_manager'), 'dispatcher', 'Earlier',
    now() - interval '1 day');
select is(pg_temp.check_as(w), '"error 42501"'::jsonb,
  tests.who(w) || ' with another membership is judged by the oldest one')
from unnest(array['a_dispatcher', 'a_manager']) w;
delete from public.memberships where display_name in ('Later', 'Earlier');

select ok(
  (select bool_and(n.value::int > 0)
   from jsonb_each_text(pg_temp.truth(co) -> 'own') n),
  'company ' || upper(co) || ' has inquiries, jobs and drafts to count')
from unnest(array['a', 'b']) co;

select is(pg_temp.check_as('a_manager'), pg_temp.truth('a'),
  'a manager of A gets the own counts and nothing of B, and the refused calls used no minute');
select results_eq('select * from pg_temp.log()',
  $$ select 'supabase-rls',
       'manager of T*** C*** asks for T*** C***''s inquiries, jobs and drafts',
       format('0 rows, 0 rows, 0 rows; own rows: %s, %s, %s',
         t #>> '{own,inquiries}', t #>> '{own,jobs}', t #>> '{own,drafts}'),
       'ok'
     from pg_temp.truth('a') t $$,
  'one run, with the text the database wrote and the counts it made');
select ok((select duration_ms between 0 and 60000 from public.demo_runs),
  'its duration is the database''s own');

select is(pg_temp.check_as(w), pg_temp.truth('a'),
  tests.who(w) || ' still gets the counts within a minute of the company''s last logged check')
from unnest(array['a_manager', 'a_admin']) w;
select pg_temp.forget_checks('59 seconds');
select is(pg_temp.check_as('a_manager'), pg_temp.truth('a'), 'also after 59 seconds');
select is((select count(*)::int from public.demo_runs), 1, 'none of those is logged');
select is(
  (select checked_at from private.isolation_checks where company_id = tests.company('a')),
  now() - interval '59 seconds',
  'and none of them starts the minute again');
select is(pg_temp.check_as('b_manager'), pg_temp.truth('b'),
  'a manager of B gets the own counts and nothing of A, on the minute of B');
select matches(
  (select result || ': ' || input from public.demo_runs order by id desc limit 1),
  '^ok: manager of T\*\*\* C\*\*\* asks for ', 'and is one more run');
select pg_temp.forget_checks('61 seconds');
delete from public.demo_runs;
select is(pg_temp.check_as('a_admin'), pg_temp.truth('a'),
  'after a minute the company is asked again');
select matches((select input from public.demo_runs), '^admin of ',
  'and logged, with the role of who asked');

-- A leak has to show: each table is opened in turn to everybody who is signed in.
create function pg_temp.check_with_leak(leaking text) returns text language plpgsql as $$
declare
  answer jsonb;
  logged text;
begin
  execute format(
    'create policy leak_probe on public.%I for select to authenticated using (true)', leaking);
  perform pg_temp.forget_checks();
  delete from public.demo_runs;
  answer := pg_temp.check_as('a_manager');
  select d.result || ': ' || d.output into logged from public.demo_runs d;
  execute format('drop policy leak_probe on public.%I', leaking);
  return format('%s | %s', (
      select string_agg(o.key, ', ' order by o.key)
      from jsonb_each_text(answer -> 'other') o where o.value::int > 0),
    regexp_replace(logged, '; own rows.*', ''));
end $$;

select matches(pg_temp.check_with_leak(v.leaking), v.expected,
  'an open policy on ' || v.leaking || ' is counted and logged as an error')
from (values
  ('inquiries', '^inquiries \| error: [1-9][0-9]* rows, 0 rows, 0 rows$'),
  ('jobs', '^jobs \| error: 0 rows, [1-9][0-9]* rows, 0 rows$'),
  ('reply_drafts', '^drafts \| error: 0 rows, 0 rows, [1-9][0-9]* rows$')
) v(leaking, expected);
delete from public.demo_runs;

-- More than one other company
insert into public.companies (id, name, slug)
values ('eeeeeeee-0000-4000-8000-000000000000', 'Third Company', 'third-company');
select pg_temp.forget_checks();
select is(pg_temp.check_as('a_manager'), pg_temp.truth('a'), 'with a third company');
select is((select input from public.demo_runs),
  'manager of T*** C*** asks for the other companies'' inquiries, jobs and drafts',
  'the run does not name one of them');
delete from public.companies where id = 'eeeeeeee-0000-4000-8000-000000000000';
delete from public.demo_runs;

-- No other company: there is nothing to prove. The delete is undone by the raise.
create function pg_temp.check_alone() returns jsonb language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.forget_checks();
  begin
    delete from public.companies where id = tests.company('b');
    answer := pg_temp.check_as('a_manager');
    raise exception using errcode = 'ZZ001';
  exception when sqlstate 'ZZ001' then
    return answer;
  end;
end $$;
select is(pg_temp.check_alone(), '"error P0002"'::jsonb,
  'without another company there is no check');
delete from public.demo_runs;
select pg_temp.forget_checks();

-- No way around: the private parts, called as SQL would reach them.
select is(pg_temp.as_user(w, s), 'error 42501', tests.who(w) || ' cannot forge a run')
from unnest(array['anon', 'a_admin', 'a_manager']) w,
     unnest(array[
       'select private.log_isolation_result(tests.company(''a''), ''manager'',
          ''{"own": {}, "other": {"inquiries": 9}}'')',
       'select private.log_demo_run(''supabase-rls'', ''i'', ''o'', 0, ''error'')',
       'insert into private.isolation_checks (company_id, checked_at)
          values (tests.company(''b''), now())',
       'insert into public.demo_runs (skill, input, output, duration_ms, result)
          values (''supabase-rls'', ''i'', ''o'', 0, ''error'')']) s;
select is(pg_temp.as_user(w, 'select private.run_isolation_check()'), 'error 42501',
  tests.who(w) || ' is refused by the private function as by the public one')
from unnest(array['anon', 'outsider', 'a_dispatcher']) w;
select is_empty('select * from pg_temp.log()', 'none of that wrote a run');
select is(pg_temp.as_user('a_manager', 'select private.run_isolation_check()'), 'ok',
  'a manager can reach the private function, which takes no counts');
select results_eq(
  'select output, result from pg_temp.log()',
  $$ select format('0 rows, 0 rows, 0 rows; own rows: %s, %s, %s',
       t #>> '{own,inquiries}', t #>> '{own,jobs}', t #>> '{own,drafts}'), 'ok'
     from pg_temp.truth('a') t $$,
  'so what it logs is what the database counted');
delete from public.demo_runs;

-- ---------------------------------------------------------------------------------------------
-- A log that cannot be written costs the run, never the work
-- ---------------------------------------------------------------------------------------------

-- The warnings that log_demo_run leaves in the server log are expected from here on.
set local client_min_messages = error;

select lives_ok(
  $$ select private.log_demo_run('Not A Slug', 'i', 'o', 0, 'ok'),
       private.log_demo_run('x', 'i', 'o', 0, 'maybe'),
       private.log_demo_run('x', null, 'o', 0, 'ok') $$,
  'logging a run the table refuses does not raise');
select is_empty('select * from pg_temp.log()', 'and writes nothing');

create function pg_temp.refuse_run() returns trigger language plpgsql as $$
begin
  raise exception 'the log is broken';
end $$;
create trigger demo_runs_broken before insert on public.demo_runs
  for each row execute function pg_temp.refuse_run();

create temp table broken_event as select gen_random_uuid() as id;
select is(pg_temp.as_server(pg_temp.delivery((select id from broken_event))), '1',
  'the webhook still ingests an event');
select is(
  (select count(*)::int from public.inbound_events e
   join public.inquiries i on i.id = e.inquiry_id
   join public.reply_drafts d on d.inquiry_id = i.id
   where e.id = (select id from broken_event)),
  1, 'with its inquiry and its draft');
select is(pg_temp.as_server(pg_temp.delivery((select id from broken_event))), '1',
  'and answers a duplicate');
select is(pg_temp.as_user('a_dispatcher', pg_temp.form_inquiry('a', 'cleaning')), 'ok',
  'the form still stores an inquiry');
select is(pg_temp.as_user('a_manager', format(
    'select public.create_job_from_inquiry(%L, %L, %L)',
    (select inquiry_id from public.inbound_events where id = (select id from broken_event)),
    'Still works', 'Somewhere')), 'ok',
  'a job is still made and changed');
select is((select count(*)::int from public.jobs where title = 'Still works'), 1,
  'the job is there');
select is(pg_temp.as_user('a_manager', pg_temp.decide(
    (select d.id from public.reply_drafts d
     join public.inbound_events e on e.inquiry_id = d.inquiry_id
     where e.id = (select id from broken_event)),
    'approved', null)), 'ok',
  'a draft is still decided');
select is(
  pg_temp.as_user('a_tech1',
    pg_temp.file_row('a_tech1', 'a_tech1', 68, 'image/png', 'png', 5)),
  'ok', 'a file is still attached');
select pg_temp.forget_checks();
select is(pg_temp.check_as('a_manager'), pg_temp.truth('a'),
  'the isolation check still answers');
select is(pg_temp.as_server(
    pg_temp.stripe('evt_fixture_3', 'checkout.session.completed', 'a_tech2')), '1',
  'a Stripe event is still answered');
select is(
  (select status::text from public.deposits
   where stripe_checkout_session_id = 'cs_test_atech2'), 'paid', 'and applied');
select is_empty('select * from pg_temp.log()', 'none of which was logged');

reset client_min_messages;
drop trigger demo_runs_broken on public.demo_runs;

-- ---------------------------------------------------------------------------------------------
-- The cap and the one way to read
-- ---------------------------------------------------------------------------------------------

select private.log_demo_run('other-skill', 'kept ' || n, 'o', 1, 'ok')
from generate_series(1, 3) n;
-- A backlog of old runs, as a busy day leaves it, and one more.
insert into public.demo_runs (skill, at, input, output, duration_ms, result)
select 'cap-skill', now() - interval '1 day' + n * interval '1 second', 'run ' || n, 'o', 1, 'ok'
from generate_series(1, 250) n;
select private.log_demo_run('cap-skill', 'run 251', 'o', 1, 'ok');
select is(
  (select count(*)::int from public.demo_runs where skill = 'cap-skill'), 200,
  'a skill keeps 200 runs');
select is(
  (select min(split_part(input, ' ', 2)::int) from public.demo_runs where skill = 'cap-skill'),
  52, 'the newest ones');
select is(
  (select count(*)::int from public.demo_runs where skill = 'other-skill'), 3,
  'the cap of one skill does not take from another');

select private.log_demo_run('long-skill', repeat('i', 600), repeat('o', 600), null, 'error');
select results_eq(
  $$ select char_length(input), char_length(output), result, duration_ms >= 0
     from public.demo_runs where skill = 'long-skill' $$,
  $$ values (500, 500, 'error', true) $$,
  'texts are cut at 500 characters, and a duration is filled in');

select function_returns('public', 'demo_runs_for', array['text'], 'setof record',
  'public.demo_runs_for(text) returns rows');
create temp view read_function as
select * from pg_proc where oid = 'public.demo_runs_for(text)'::regprocedure;
select is((select proargnames[2:] from read_function),
  array['at', 'input', 'output', 'duration_ms', 'result'], 'it returns these columns');
select ok((select provolatile = 's' and prosecdef from read_function),
  'it is stable and security definer');
select is((select proconfig from read_function), array['search_path=""'],
  'it has an empty search_path');
select ok(has_function_privilege(r, 'public.demo_runs_for(text)', 'execute'),
  'the ' || r || ' role may read through it')
from unnest(array['anon', 'authenticated', 'service_role']) r;
select ok(
  (select not exists (
     select 1 from aclexplode(p.proacl) a where a.grantee = 0)
   from pg_proc p where p.oid = 'public.demo_runs_for(text)'::regprocedure),
  'it is not granted to PUBLIC');

-- Run 100 becomes the newest by time, although it is not the last one written.
update public.demo_runs set at = now() + interval '1 hour'
where skill = 'cap-skill' and input = 'run 100';
select is(
  tests.read_as('anon', $$ select input from public.demo_runs_for('cap-skill') $$),
  (select array(select 'run ' || n from generate_series(203, 251) n
     union all select 'run 100' order by 1))::text,
  'an anonymous visitor gets the 50 newest runs of the skill');
select results_eq(
  $$ select input from public.demo_runs_for('cap-skill') limit 3 $$,
  array['run 100', 'run 251', 'run 250'],
  'newest first, by time and then by order of writing');
select is(
  tests.read_as(w, $$ select input from public.demo_runs_for('other-skill') $$),
  array['kept 1', 'kept 2', 'kept 3']::text,
  tests.who(w) || ' reads the runs of one skill')
from unnest(array['anon', 'a_manager', 'outsider']) w;
select is_empty(
  format('select * from public.demo_runs_for(%L)', slug),
  'no rows for ' || what)
from (values
  ('a skill without runs', 'unknown-skill'),
  ('a malformed slug', 'Cap Skill'),
  ('a pattern', '%'),
  ('an empty slug', ''),
  ('no slug', null)
) v(what, slug);

select is(tests.read_as(w, 'select id from public.demo_runs'), 'error 42501',
  tests.who(w) || ' cannot read the table')
from unnest(array['anon', 'a_admin', 'a_manager', 'outsider']) w;
select is(pg_temp.as_server('select * from public.demo_runs where skill = ''other-skill'''),
  '3', 'the service role reads the table');
select is(pg_temp.as_user(w, s), 'error 42501', tests.who(w) || ' cannot write the log')
from unnest(array['anon', 'a_admin', 'a_manager']) w,
     unnest(array[
       'insert into public.demo_runs (skill, input, output, duration_ms, result)
        values (''x'', ''i'', ''o'', 0, ''ok'')',
       'update public.demo_runs set input = ''x''',
       'delete from public.demo_runs',
       'select private.log_demo_run(''x'', ''i'', ''o'', 0, ''ok'')']) s;
set local role service_role;
select throws_ok(s, '42501', null, 'the service role cannot write the log')
from unnest(array[
  'insert into public.demo_runs (skill, input, output, duration_ms, result)
   values (''x'', ''i'', ''o'', 0, ''ok'')',
  'update public.demo_runs set input = ''x''',
  'delete from public.demo_runs']) s;
reset role;

-- ---------------------------------------------------------------------------------------------
-- Nothing personal in the log: every path on the demo data and on the fixture, then every
-- value those rows hold is searched for in every run.
-- ---------------------------------------------------------------------------------------------

set local role service_role;
select public.reset_demo() is not null as reset;
reset role;
select tests.create_fixture();
delete from public.demo_runs;

create temp table private_value (value text);

create function pg_temp.collect() returns void language sql as $$
  insert into private_value
  select v from public.inquiries i,
    lateral unnest(array[i.customer_name, i.customer_email, i.customer_phone, i.message]) v
  union all
  select w from public.inquiries i, lateral regexp_split_to_table(i.customer_name, '\s+') w
  where char_length(w) >= 3
  union all
  select v from public.jobs j, lateral unnest(array[j.title, j.address, j.notes]) v
  union all
  select v from public.reply_drafts d,
    lateral unnest(array[d.body, d.final_body, d.decision_note]) v
  union all
  select v from public.outbox o, lateral unnest(array[o.to_email, o.body]) v
  union all
  select original_name from public.job_files
  union all
  select name from public.companies
  union all
  select display_name from public.memberships
  union all
  select email from auth.users
  union all
  select v from public.subcontractors s,
    lateral unnest(array[s.name, s.email, s.stripe_account_id]) v
$$;

-- The seeded users act through their claims; company 1 is Fixwell, 2 Harbourline.
create function pg_temp.claim(company int, n int) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', repeat(company::text, 8) || '-0000-4000-8000-00000000000' || n,
    'role', 'authenticated')::text, true)
$$;

select pg_temp.collect();

-- Every path on the demo data.
select pg_temp.claim(1, 2);
set local role authenticated;
select public.run_isolation_check();
select public.create_job_from_inquiry('11111111-1111-4000-8000-000000000001',
  'Sink leak at Pemberton', '12 Saltmarsh Row, Northbay');
select public.decide_reply_draft('11111111-3333-4000-8000-000000000001', 'approved',
  'Dear Avery, we will call 555-0110.');
select public.decide_reply_draft('11111111-3333-4000-8000-000000000002', 'rejected', null,
  'Call Rowan instead.');
update public.jobs set notes = 'Ring Marisol Venn first.'
where id = '11111111-2222-4000-8000-000000000002';
delete from public.jobs where id = '11111111-2222-4000-8000-000000000008';
insert into public.inquiries
  (company_id, source, service_type, customer_name, customer_email, customer_phone, message)
values ('11111111-0000-4000-8000-000000000000', 'form', 'other', 'Quentin Harrow',
  'quentin.harrow@example.com', '555-0177', 'My gate is stuck.');
insert into public.job_files (company_id, job_id, id, object_path, original_name, content_type,
  size_bytes, uploaded_by)
values ('11111111-0000-4000-8000-000000000000', '11111111-2222-4000-8000-000000000001',
  '11111111-5555-4000-8000-000000000009',
  '11111111-0000-4000-8000-000000000000/11111111-2222-4000-8000-000000000001/'
    || '11111111-5555-4000-8000-000000000009.pdf',
  'pemberton-invoice.pdf', 'application/pdf', 2048, '11111111-0000-4000-8000-000000000002');
reset role;
select pg_temp.claim(2, 2);
set local role authenticated;
select public.run_isolation_check();
select public.decide_reply_draft('22222222-3333-4000-8000-000000000001', 'approved');
reset role;
-- A deposit on a finished job of Fixwell, paid, released and paid out.
set local role service_role;
select public.set_subcontractor_account('11111111-6666-4000-8000-000000000001',
  'acct_fixtureSweep');
reset role;
select pg_temp.claim(1, 2);
set local role authenticated;
create temp table sweep_deposit as
select public.request_deposit('11111111-2222-4000-8000-000000000003',
  '11111111-6666-4000-8000-000000000001', 15000) as id;
grant select on sweep_deposit to service_role;
reset role;
set local role service_role;
select public.apply_stripe_event('evt_fixture_sweep1', 'checkout.session.completed', null, false,
  jsonb_build_object('id', 'cs_test_fixtureSweep', 'payment_status', 'paid',
    'amount_total', 15000, 'currency', 'eur', 'client_reference_id', id,
    'metadata', jsonb_build_object('deposit_id', id)))
from sweep_deposit;
reset role;
set local role authenticated;
select public.release_deposit((select id from sweep_deposit));
reset role;
set local role service_role;
select public.apply_stripe_event('evt_fixture_sweep2', 'payout.paid', 'acct_fixtureSweep', false,
  jsonb_build_object('id', 'po_fixtureSweep', 'amount', 13500, 'currency', 'eur',
    'metadata', jsonb_build_object('deposit_id', id, 'payout_epoch', '1')))
from sweep_deposit;
reset role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
set local role service_role;
create temp table sweep_event as select gen_random_uuid() as id;
select * from public.ingest_inquiry_event('fixwell', (select id from sweep_event),
  'inquiry.created', 'website',
  '{"source": "form", "service_type": "plumbing", "customer_name": "Ottilie Brandt",
    "customer_email": "ottilie.brandt@example.com", "customer_phone": "555-0188",
    "message": "The bath will not drain."}',
  '{"name": "O*** B***"}');
select * from public.ingest_inquiry_event('fixwell', (select id from sweep_event),
  'inquiry.created', 'website', '{}', '{"name": "O*** B***"}');
reset role;
select set_config('request.jwt.claims', '', true);

-- And on the fixture.
select is(pg_temp.as_user('a_manager', format(
    'select public.create_job_from_inquiry(%L, %L, %L)',
    tests.inquiry('a1'), 'Robin Sample tap', '1 Alder Street, Northbay')), 'ok',
  'the fixture: a job from an inquiry');
select is(pg_temp.as_user('a_manager', pg_temp.decide(
    pg_temp.draft('a2', 'Dear Kim Placeholder, we will ring 555-0102.'), 'approved', null)),
  'ok', 'the fixture: an approval');
select is(pg_temp.as_user('a_tech1',
    pg_temp.file_row('a_tech1', 'a_tech1', 68, 'image/png', 'png', 6)), 'ok',
  'the fixture: an attached file');

select pg_temp.collect();

select is((select count(*)::int from public.demo_runs), 19, 'every action of the sweep was logged');
select is(
  (select array_agg(distinct skill order by skill) from public.demo_runs),
  array['human-approval-queue', 'nextjs-supabase-app', 'stripe-connect-payouts',
    'supabase-auth-storage', 'supabase-edge-functions', 'supabase-realtime', 'supabase-rls'],
  'the sweep reached every logged feature');
select cmp_ok(
  (select count(distinct value)::int from private_value where value <> ''), '>', 200,
  'and collected the values to search for');
select is_empty(
  $$ select distinct d.skill, d.input, d.output, v.value
     from public.demo_runs d
     join private_value v
       on v.value <> '' and position(v.value in d.input || ' ' || d.output) > 0 $$,
  'no run holds a name, email, phone, address, message, note, title, draft or file name');

select * from finish();
rollback;
