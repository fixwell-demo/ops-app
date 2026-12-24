-- A company of the demo holds 300 inquiries and 300 jobs at most, so that the published logins
-- cannot pile up more than the nightly reset can clear.
begin;
select plan(32);
select tests.create_fixture();

create function pg_temp.total(relation text, co text) returns int language plpgsql as $$
declare
  result int;
begin
  execute format('select count(*) from public.%I where company_id = %L', relation,
    tests.company(co)) into result;
  return result;
end $$;

-- An insert of `n` inquiries into a company, in one statement.
create function pg_temp.inquiries(co text, n int) returns text language sql as $$
  select format(
    'insert into public.inquiries (company_id, source, service_type, customer_name, message)
     select %L, ''phone'', ''other'', ''Caller '' || g, ''Call back.''
     from generate_series(1, %s) g', tests.company(co), n)
$$;

create function pg_temp.jobs(co text, n int) returns text language sql as $$
  select format(
    'insert into public.jobs (company_id, title, service_type, address)
     select %L, ''Visit '' || g, ''other'', ''Somewhere''
     from generate_series(1, %s) g', tests.company(co), n)
$$;

create function pg_temp.fill(statement text) returns void language plpgsql as $$
begin
  execute statement;
end $$;

-- Runs `statement` as `label`: 'ok', or 'error <sqlstate>'.
create function pg_temp.as_user(label text, statement text) returns text language sql as $$
  select tests.effect(label, statement, 'select ''ok''::text')
$$;

create function pg_temp.delivery(event_id uuid) returns text language sql as $$
  select format(
    'select * from public.ingest_inquiry_event(%L, %L, %L, %L, %L, %L)',
    'test-company-a', event_id, 'inquiry.created', 'website',
    '{"source": "form", "service_type": "plumbing", "customer_name": "Jamie Fixture",
      "message": "The washing machine stops halfway."}',
    '{"name": "J*** F***"}')
$$;

create function pg_temp.as_server(statement text) returns text language plpgsql as $$
declare
  result text := 'ok';
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  begin
    execute statement;
  exception when others then
    result := 'error ' || sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return result;
end $$;

create temp table event (key text primary key, id uuid);
insert into event values ('early', gen_random_uuid()), ('late', gen_random_uuid());
grant select on event to service_role;
select is(pg_temp.as_server(pg_temp.delivery((select id from event where key = 'early'))), 'ok',
  'an event is ingested while there is room');

-- One statement for more than fits
select is(pg_temp.as_user('a_dispatcher', pg_temp.inquiries('a', 400)), 'error P0009',
  '400 inquiries in one statement are refused');
select is(pg_temp.total('inquiries', 'a'), 3, 'not one of them is stored');
select is(pg_temp.as_user('a_dispatcher', pg_temp.jobs('a', 400)), 'error P0009',
  '400 jobs in one statement are refused');
select is(pg_temp.total('jobs', 'a'), 3, 'not one of them is stored');

-- Up to the cap and one over
select is(pg_temp.as_user('a_dispatcher', pg_temp.inquiries('a', 297)), 'ok',
  'a company takes its 300th inquiry');
select is(pg_temp.total('inquiries', 'a'), 300, 'and holds 300');
select throws_ok(pg_temp.inquiries('a', 1), 'P0009', 'this company has reached its demo limit',
  'the 301st inquiry is refused, by the owner too');
select is(pg_temp.as_user('a_dispatcher', pg_temp.inquiries('a', 1)), 'error P0009',
  'and from a signed-in user');
select is(pg_temp.as_server(pg_temp.inquiries('a', 1)), 'error P0009',
  'and from the service role');

select is(pg_temp.as_user('a_dispatcher', pg_temp.jobs('a', 297)), 'ok',
  'a company takes its 300th job');
select is(pg_temp.total('jobs', 'a'), 300, 'and holds 300');
select throws_ok(pg_temp.jobs('a', 1), 'P0009', 'this company has reached its demo limit',
  'the 301st job is refused');
select is(pg_temp.as_user('a_dispatcher', pg_temp.jobs('a', 1)), 'error P0009',
  'and from a signed-in user');

-- Whoever may not write there learns nothing of how full it is.
select is(pg_temp.as_user(w, s), 'error 42501',
  tests.who(w) || ' is refused by the policy, full or not')
from unnest(array['outsider', 'a_tech1', 'b_manager']) w,
     unnest(array[pg_temp.inquiries('a', 1), pg_temp.jobs('a', 1)]) s;

-- The other company
select is(pg_temp.as_user('b_dispatcher', pg_temp.inquiries('b', 1)), 'ok',
  'the other company still takes inquiries');
select is(pg_temp.as_user('b_dispatcher', pg_temp.jobs('b', 1)), 'ok', 'and jobs');

-- The paths that insert on someone's behalf
select is(pg_temp.as_server(pg_temp.delivery((select id from event where key = 'late'))),
  'error P0009', 'the webhook is refused at the cap');
select is_empty(
  $$ select 1 from public.inbound_events where id = (select id from event where key = 'late') $$,
  'and records nothing, so the event can be delivered again');
select is(pg_temp.as_server(pg_temp.delivery((select id from event where key = 'early'))), 'ok',
  'a repeat of an event it has is still answered');

select is(pg_temp.as_user('a_manager', format(
    'select public.create_job_from_inquiry(%L, %L, %L)',
    tests.inquiry('a1'), 'One too many', 'Somewhere')), 'error P0009',
  'a job cannot be made from an inquiry at the cap');
select is(
  (select status::text from public.inquiries where id = tests.inquiry('a1')), 'new',
  'and the inquiry stays as it was');

-- Deleting frees room
select is(pg_temp.as_user('a_manager', format(
    'delete from public.inquiries where id = %L', tests.inquiry('a2'))), 'ok',
  'an inquiry is deleted');
select is(pg_temp.as_server(pg_temp.delivery((select id from event where key = 'late'))), 'ok',
  'and the refused event now goes in');
select is(pg_temp.as_user('a_manager', format(
    'delete from public.jobs where id = %L', tests.job('a_open'))), 'ok', 'a job is deleted');
select is(pg_temp.as_user('a_manager', format(
    'select public.create_job_from_inquiry(%L, %L, %L)',
    tests.inquiry('a1'), 'Fits again', 'Somewhere')), 'ok',
  'and a job is made from the inquiry');
select is(pg_temp.total('jobs', 'a'), 300, 'which fills the company again');

select * from finish();
rollback;
