-- Live job changes: every write on jobs broadcasts a signal on the private topic of its company,
-- and row-level security on realtime.messages lets only office members of that company receive it.
--
-- The Realtime server authorizes a subscriber by running as their role with the setting
-- "realtime.topic" holding the channel name, and reading a message on that topic. The tests do
-- the same. No connected client is needed.
begin;
select plan(85);
select tests.create_fixture();

create function pg_temp.topic(c text) returns text language sql as $$
  select 'company:' || tests.company(c) || ':jobs'
$$;

create function pg_temp.is_office(label text) returns boolean language sql as $$
  select coalesce(tests.role_of(label) in ('admin', 'manager', 'dispatcher'), false)
$$;

-- What `label` reads of the messages stored on `stored`, while subscribed to `subscribed`.
create function pg_temp.receives(label text, subscribed text, stored text) returns text
language plpgsql as $$
begin
  perform set_config('realtime.topic', subscribed, true);
  return tests.read_as(label, format(
    'select payload ->> ''marker'' from realtime.messages
     where topic = %L and event = ''probe''', stored));
end $$;

-- Every message stored on the topics of the two test companies, without the id that
-- realtime.send adds.
create function pg_temp.sent() returns text language sql as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'topic', m.topic, 'event', m.event, 'private', m.private, 'extension', m.extension,
      'payload', m.payload - 'id')
    order by m.topic, m.payload ->> 'job_id'), '[]')::text
  from realtime.messages m
  where m.topic in (pg_temp.topic('a'), pg_temp.topic('b'))
$$;

create function pg_temp.message(c text, job uuid, op text, status text) returns jsonb
language sql as $$
  select jsonb_build_object(
    'topic', pg_temp.topic(c), 'event', 'job_changed', 'private', true, 'extension', 'broadcast',
    'payload', jsonb_build_object('job_id', job, 'op', op, 'status', status))
$$;

create function pg_temp.forget_messages() returns void language sql as $$
  delete from realtime.messages where topic in (pg_temp.topic('a'), pg_temp.topic('b'))
$$;

-- Runs `statement` as `label` on an empty topic and returns what was broadcast.
create function pg_temp.broadcast_of(label text, statement text) returns text
language plpgsql as $$
begin
  perform pg_temp.forget_messages();
  return tests.effect(label, statement, 'select pg_temp.sent()');
end $$;

-- private.realtime_company_id

select is(
  private.realtime_company_id(pg_temp.topic(c)), tests.company(c),
  'the jobs topic of company ' || upper(c) || ' names company ' || upper(c))
from unnest(array['a', 'b']) c;

select is(private.realtime_company_id(t.topic), null::uuid, t.what || ' names no company')
from (values
  ('a topic without a uuid', 'company:x:jobs'),
  ('a topic with a malformed uuid', 'company:aaaaaaaa-0000-4000-8000-00000000000:jobs'),
  ('a topic with 36 characters that are not a uuid',
   'company:------------------------------------:jobs'),
  ('a topic with an upper-case uuid',
   'company:AAAAAAAA-0000-4000-8000-000000000000:jobs'),
  ('a topic without a suffix', 'company:' || tests.company('a')),
  ('a topic without a prefix', tests.company('a') || ':jobs'),
  ('a topic with an extra segment', pg_temp.topic('a') || ':all'),
  ('a topic behind an extra segment', 'x:' || pg_temp.topic('a')),
  ('a topic with another suffix', 'company:' || tests.company('a') || ':inquiries'),
  ('a topic with an upper-case prefix', 'Company:' || tests.company('a') || ':jobs'),
  ('a topic followed by a new line', pg_temp.topic('a') || chr(10)),
  ('an empty topic', ''),
  ('a missing topic', null)
) t(what, topic);

-- The policy on realtime.messages. One probe message per topic, stored the way the trigger
-- stores its own.

select realtime.send(jsonb_build_object('marker', c), 'probe', pg_temp.topic(c), true)
from unnest(array['a', 'b']) c;
select realtime.send('{"marker": "malformed"}'::jsonb, 'probe', 'company:x:jobs', true);

select is(
  (select array_agg(payload ->> 'marker' order by payload ->> 'marker')
   from realtime.messages where event = 'probe'),
  array['a', 'b', 'malformed'],
  'the probe messages are stored, so an empty read below means refused');

select is(
  pg_temp.receives(w, pg_temp.topic(c), pg_temp.topic(c)),
  case when pg_temp.is_office(w) and split_part(w, '_', 1) = c
    then array[c]::text else '{}' end,
  tests.who(w)
    || case when pg_temp.is_office(w) and split_part(w, '_', 1) = c
         then ' receives' else ' receives nothing of' end
    || ' the job changes of company ' || upper(c))
from unnest(array['a', 'b']) c,
  (select tests.signed_in() union all select 'anon') s(w);

select is(
  pg_temp.receives(w, 'company:x:jobs', stored), '{}',
  tests.who(w) || ' subscribed to a malformed topic receives nothing')
from (select tests.signed_in() union all select 'anon') s(w),
  (values ('company:x:jobs')) t(stored);

select is(
  pg_temp.receives(split_part(c, ',', 1) || '_dispatcher',
    pg_temp.topic(split_part(c, ',', 1)), pg_temp.topic(split_part(c, ',', 2))),
  '{}',
  'a dispatcher of company ' || upper(split_part(c, ',', 1))
    || ' subscribed to their own topic cannot read the messages of company '
    || upper(split_part(c, ',', 2)))
from unnest(array['a,b', 'b,a']) c;

insert into realtime.messages (topic, extension, event, private, payload)
values (pg_temp.topic('a'), 'presence', 'probe', true, '{"marker": "presence"}');
select is(
  pg_temp.receives('a_admin', pg_temp.topic('a'), pg_temp.topic('a')), '{a}',
  'the policy covers broadcast only: an admin of company A cannot read a presence message');

-- No client role sends

select set_config('realtime.topic', pg_temp.topic('a'), true);

select is(
  tests.attempt(w,
    format(
      'insert into realtime.messages (topic, extension, event, private, payload)
       values (%L, ''broadcast'', ''job_changed'', true, ''{}'')', pg_temp.topic('a')),
    'realtime.messages'),
  '42501 unchanged',
  tests.who(w) || ' cannot send on the job topic of company A')
from (select tests.signed_in() union all select 'anon') s(w);

select is(
  tests.attempt(w, $$ update realtime.messages set payload = '{}' $$, 'realtime.messages'),
  'unchanged',
  tests.who(w) || ' cannot rewrite a stored message')
from unnest(array['a_admin', 'outsider', 'anon']) w;

-- realtime.send reports a refused insert as a warning, not as an error.
set local client_min_messages = error;
select is(
  tests.attempt(w,
    format('select realtime.send(''{}''::jsonb, ''job_changed'', %L, true)', pg_temp.topic('a')),
    'realtime.messages'),
  'unchanged',
  tests.who(w) || ' cannot send through realtime.send either')
from unnest(array['a_admin', 'outsider', 'anon']) w;
reset client_min_messages;

select is(
  (select array_agg(cmd || ' ' || roles::text order by cmd) from pg_policies
   where schemaname = 'realtime' and tablename = 'messages'),
  array['SELECT {authenticated}'],
  'the one policy on realtime messages lets signed-in users read, and nobody send');

-- The trigger. Writes are made by client roles, which hold no right to send themselves.

select is(
  pg_temp.broadcast_of('a_dispatcher', format(
    'insert into public.jobs (id, company_id, title, service_type, address)
     values (%L, %L, ''Unblock a drain'', ''plumbing'', ''4 Dune Way, Northbay'')',
    'aaaaaaaa-2222-4000-8000-000000000009', tests.company('a'))),
  jsonb_build_array(pg_temp.message(
    'a', 'aaaaaaaa-2222-4000-8000-000000000009', 'INSERT', 'scheduled'))::text,
  'creating a job in company A broadcasts one signal, on the topic of company A only');

select is(
  (select array_agg(k order by k) from realtime.messages m, jsonb_object_keys(m.payload) k
   where m.topic = pg_temp.topic('a')),
  array['id', 'job_id', 'op', 'status'],
  'the signal carries the job id, the operation, the status and a message id, nothing else');
select isnt(
  (select payload ->> 'id' from realtime.messages where topic = pg_temp.topic('a')),
  'aaaaaaaa-2222-4000-8000-000000000009',
  'the message id is not the id of the job');

select is(
  pg_temp.broadcast_of('a_manager', format(
    'update public.jobs set title = ''Renamed'', address = ''5 Elm Way, Northbay'',
       notes = ''Gate code at the desk'' where id = %L', tests.job('a_tech1'))),
  jsonb_build_array(pg_temp.message('a', tests.job('a_tech1'), 'UPDATE', 'assigned'))::text,
  'changing a job broadcasts one signal without its title, address or notes');

select is(
  pg_temp.broadcast_of('a_tech1', format(
    'update public.jobs set status = ''in_progress'' where id = %L', tests.job('a_tech1'))),
  jsonb_build_array(pg_temp.message('a', tests.job('a_tech1'), 'UPDATE', 'in_progress'))::text,
  'a technician moving their job broadcasts the new status');

select is(
  pg_temp.broadcast_of('a_admin', format(
    'delete from public.jobs where id = %L', tests.job('a_tech2'))),
  jsonb_build_array(pg_temp.message('a', tests.job('a_tech2'), 'DELETE', null))::text,
  'deleting a job broadcasts one signal with no status on the topic of its company');

select is(
  pg_temp.broadcast_of('b_manager', format(
    'update public.jobs set status = ''cancelled'' where id = %L', tests.job('b_open'))),
  jsonb_build_array(pg_temp.message('b', tests.job('b_open'), 'UPDATE', 'cancelled'))::text,
  'a change in company B is broadcast on the topic of company B only');

select is(
  pg_temp.broadcast_of('a_dispatcher', 'update public.jobs set notes = ''All jobs'''),
  (select jsonb_agg(pg_temp.message('a', id, 'UPDATE', status::text) order by id::text)::text
   from public.jobs where company_id = tests.company('a')),
  'a statement that changes several jobs broadcasts one signal for each of them');

-- A failing send. realtime.messages refuses every insert from here on, which is also what happens
-- when the partition of the day does not exist yet.
create function pg_temp.refuse_message() returns trigger language plpgsql as $$
begin
  raise exception 'message refused by the test';
end $$;
create trigger test_refuse_message before insert on realtime.messages
  for each row execute function pg_temp.refuse_message();

select throws_ok(
  format('insert into realtime.messages (topic, extension) values (%L, ''broadcast'')',
    pg_temp.topic('a')),
  'P0001', 'message refused by the test',
  'messages can no longer be stored');

-- The warning that realtime.send raises for the failed insert is expected.
set local client_min_messages = error;
select is(
  pg_temp.broadcast_of('a_manager', format(
    'update public.jobs set notes = ''Saved anyway'' where id = %L', tests.job('a_open'))),
  '[]',
  'no signal is stored while sending fails');
reset client_min_messages;
select is(
  (select notes from public.jobs where id = tests.job('a_open')), 'Saved anyway',
  'a job is still saved when its signal cannot be sent');

select * from finish();
rollback;
