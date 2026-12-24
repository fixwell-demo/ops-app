-- ingest_inquiry_event: one inbound event becomes one inquiry of one company with one sample
-- reply waiting for a decision, however often it is delivered, and inbound_events records it
-- for the office of that company.
begin;
select plan(134);
select tests.create_fixture();

create temp table event (key text primary key, id uuid not null default gen_random_uuid());
insert into event (key) values ('first'), ('second'), ('company b'), ('refused'),
  ('no phone key'), ('null phone'), ('atomic'), ('ampersand'), ('punycode');

create function pg_temp.event(label text) returns uuid language sql as $$
  select id from event where key = label
$$;

create function pg_temp.payload(overrides jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object(
    'source', 'form',
    'service_type', 'appliance_repair',
    'customer_name', 'Jamie Fixture',
    'customer_email', 'jamie.fixture@example.com',
    'customer_phone', '555-0142',
    'message', 'The washing machine stops halfway.') || overrides
$$;

create function pg_temp.summary(service text default 'appliance_repair') returns jsonb
language sql as $$
  select jsonb_build_object(
    'name', 'J*** F***', 'email', 'j***@example.com', 'service', service)
$$;

create function pg_temp.call(
  event_id uuid,
  inquiry jsonb default pg_temp.payload(),
  company text default 'test-company-a',
  summary jsonb default pg_temp.summary()
) returns text language sql as $$
  select format(
    'select inquiry_id, duplicate from public.ingest_inquiry_event(%L, %L, %L, %L, %L, %L)',
    company, event_id, 'inquiry.created', 'website', inquiry, summary)
$$;

-- The rows `statement` returns to the service role, or 'error <sqlstate>'.
create function pg_temp.as_server(statement text) returns jsonb language plpgsql as $$
declare
  result jsonb;
begin
  set local role service_role;
  begin
    execute format('select coalesce(jsonb_agg(to_jsonb(r)), ''[]'') from (%s) r', statement)
      into result;
  exception when others then
    result := to_jsonb('error ' || sqlstate);
  end;
  reset role;
  return result;
end $$;

-- A write by the service role: 'written', or 'error <sqlstate>'.
create function pg_temp.server_write(statement text) returns text language plpgsql as $$
declare
  result text := 'written';
begin
  set local role service_role;
  begin
    execute statement;
  exception when others then
    result := 'error ' || sqlstate;
  end;
  reset role;
  return result;
end $$;

-- The sqlstate and message of the error `statement` raises for `label`.
create function pg_temp.failure(label text, statement text) returns text
language plpgsql as $$
declare
  result text := 'no error';
begin
  if label = 'anon' then perform tests.login_anon(); else perform tests.login_as(label); end if;
  begin
    execute statement;
  exception when others then
    result := sqlstate || ' ' || sqlerrm;
  end;
  perform tests.logout();
  return result;
end $$;

-- How many events, inquiries and drafts there are, as the owner sees them.
create function pg_temp.totals() returns text language sql as $$
  select format('events: %s, inquiries: %s, drafts: %s',
    (select count(*) from public.inbound_events),
    (select count(*) from public.inquiries),
    (select count(*) from public.reply_drafts))
$$;

-- The table and the function
select has_table('public'::name, 'inbound_events'::name, 'table public.inbound_events exists');
select col_is_pk('public'::name, 'inbound_events'::name, 'id'::name,
  'the event id of the sender is the primary key');
select has_index('public'::name, 'inbound_events'::name,
  'inbound_events_company_id_received_at_idx'::name,
  'the delivery log of a company has an index on company and time');
select has_function('public', 'ingest_inquiry_event',
  array['text', 'uuid', 'text', 'text', 'jsonb', 'jsonb', 'integer'],
  'public.ingest_inquiry_event(text, uuid, text, text, jsonb, jsonb, integer) exists');

create temp view ingest as
select * from pg_proc
where oid = to_regprocedure('public.ingest_inquiry_event(text,uuid,text,text,jsonb,jsonb,integer)');

select is((select prosecdef from ingest), true,
  'it runs with the rights of its owner (security definer)');
select is((select proconfig from ingest), array['search_path=""'],
  'it has an empty search_path');
select is(
  (select proowner from ingest),
  (select proowner from pg_proc
   where oid = to_regprocedure('private.company_ids_with_role(public.member_role[])')),
  'it has the same owner as the other security definer functions');
select ok(
  not has_function_privilege(r, (select oid from ingest), 'execute'),
  'the ' || r || ' role may not execute it')
from unnest(array['anon', 'authenticated']) r;
select ok(
  has_function_privilege('service_role', (select oid from ingest), 'execute'),
  'the service_role role may execute it');
select ok(
  (select not exists (
     select 1 from aclexplode(coalesce(i.proacl, acldefault('f', i.proowner))) a
     where a.grantee = 0)
   from ingest i),
  'it is not executable by PUBLIC');

-- Who cannot call it
create temp table before_refusals as select pg_temp.totals() as totals;
select is(
  pg_temp.failure(w, pg_temp.call(pg_temp.event('refused'))),
  '42501 permission denied for function ingest_inquiry_event',
  tests.who(w) || ' cannot call it')
from (select 'anon' union all select tests.signed_in()) who(w);
select is(pg_temp.totals(), (select totals from before_refusals),
  'none of the refused callers wrote anything');

-- First delivery
create temp table first_call as
select pg_temp.as_server(pg_temp.call(pg_temp.event('first'))) as result;

select is(
  (select jsonb_array_length(result) from first_call), 1,
  'a first delivery answers with one row');
select is(
  (select result -> 0 -> 'duplicate' from first_call), 'false'::jsonb,
  'a first delivery is not a duplicate');

create function pg_temp.first_inquiry() returns uuid language sql as $$
  select (result -> 0 ->> 'inquiry_id')::uuid from first_call
$$;

select results_eq(
  $$ select company_id, source::text, status::text, service_type::text, customer_name,
       customer_email, customer_phone, message
     from public.inquiries where id = pg_temp.first_inquiry() $$,
  $$ values (tests.company('a'), 'form', 'new', 'appliance_repair', 'Jamie Fixture',
       'jamie.fixture@example.com', '555-0142', 'The washing machine stops halfway.') $$,
  'it creates the inquiry in the named company with the given fields and status new');
select results_eq(
  $$ select id, company_id, type, source, inquiry_id, summary, received_at = now()
     from public.inbound_events $$,
  $$ values (pg_temp.event('first'), tests.company('a'), 'inquiry.created', 'website',
       pg_temp.first_inquiry(), pg_temp.summary(), true) $$,
  'it records one event linked to that inquiry, with the summary as given');
select results_eq(
  $$ select company_id, origin::text, status::text, external_id, final_body, body
     from public.reply_drafts where inquiry_id = pg_temp.first_inquiry() $$,
  $$ values (tests.company('a'), 'fixture', 'pending', null::uuid, null::text,
       private.sample_reply('appliance_repair', 'Jamie Fixture', 'Test Company A')) $$,
  'it gives that inquiry exactly one pending sample draft, built from the template');

-- The same event again
create temp table after_first as
select pg_temp.totals() as totals,
  tests.snapshot('public.inquiries') as inquiries,
  tests.snapshot('public.inbound_events') as events,
  tests.snapshot('public.reply_drafts') as drafts;

select is(
  pg_temp.as_server(format(
    'select inquiry_id, duplicate from public.ingest_inquiry_event(%L, %L, %L, %L, %L, %L)',
    'test-company-a', pg_temp.event('first'), 'other.type', 'voice',
    pg_temp.payload('{"source": "voice", "customer_name": "Another Name", "message": "Other"}'),
    pg_temp.summary('plumbing'))),
  jsonb_build_array(
    jsonb_build_object('inquiry_id', pg_temp.first_inquiry(), 'duplicate', true)),
  'the same event id with another payload answers with the first inquiry, as a duplicate');
select is(pg_temp.totals(), (select totals from after_first),
  'a duplicate adds no inquiry and no event');
select is(tests.snapshot('public.inquiries'), (select inquiries from after_first),
  'a duplicate leaves the stored inquiry unchanged');
select is(tests.snapshot('public.inbound_events'), (select events from after_first),
  'a duplicate leaves the recorded event unchanged');
select is(tests.snapshot('public.reply_drafts'), (select drafts from after_first),
  'a duplicate adds no draft');

-- The same event id for another company
select is(
  pg_temp.as_server(pg_temp.call(pg_temp.event('first'), company => 'test-company-b')),
  to_jsonb('error 23505'::text),
  'the event id of company A delivered for company B is refused');
select throws_ok(
  pg_temp.call(pg_temp.event('first'), company => 'test-company-b'),
  '23505', 'event id belongs to another company', 'the refusal says why');
select is(pg_temp.totals(), (select totals from after_first),
  'the refused delivery adds no inquiry and no event to either company');
select is(tests.snapshot('public.inquiries'), (select inquiries from after_first),
  'the refused delivery leaves every inquiry unchanged');
select is(tests.snapshot('public.inbound_events'), (select events from after_first),
  'the refused delivery leaves the original event unchanged');
select is(tests.snapshot('public.reply_drafts'), (select drafts from after_first),
  'the refused delivery writes no draft');
select is(
  pg_temp.as_server(pg_temp.call(pg_temp.event('first'))),
  jsonb_build_array(
    jsonb_build_object('inquiry_id', pg_temp.first_inquiry(), 'duplicate', true)),
  'the company of the event still gets its duplicate answer');

-- Another event
create temp table second_call as
select pg_temp.as_server(pg_temp.call(pg_temp.event('second'))) as result;
select is(
  (select result -> 0 -> 'duplicate' from second_call), 'false'::jsonb,
  'another event id with the same payload is not a duplicate');
select isnt(
  (select (result -> 0 ->> 'inquiry_id')::uuid from second_call), pg_temp.first_inquiry(),
  'another event id creates a second inquiry');
select is(
  (select count(*)::int from public.inquiries
   where company_id = tests.company('a') and customer_name = 'Jamie Fixture'),
  2, 'there are now two inquiries from the two events');
select is(
  (select count(*)::int from public.reply_drafts
   where inquiry_id = (select (result -> 0 ->> 'inquiry_id')::uuid from second_call)
     and status = 'pending'),
  1, 'the second inquiry has its own pending draft');

-- Refused input: nothing is written, not even the event
create temp table before_invalid as select pg_temp.totals() as totals;

select is(
  pg_temp.as_server(pg_temp.call(pg_temp.event('refused'), company => 'no-such-company')),
  to_jsonb('error P0002'::text), 'an unknown company slug is refused');
select is(
  pg_temp.as_server(pg_temp.call(pg_temp.event('refused'), company => null)),
  to_jsonb('error P0002'::text), 'a missing company slug is refused');
select is(
  pg_temp.as_server(pg_temp.call(pg_temp.event('refused'), pg_temp.payload(v.change))),
  to_jsonb('error ' || v.code), v.label || ' is refused')
from (values
  ('an unknown service type', '{"service_type": "appliance-repair"}'::jsonb, '22P02'),
  ('an unknown inquiry source', '{"source": "website"}', '22P02'),
  ('a name of 201 characters', jsonb_build_object('customer_name', repeat('x', 201)), '23514'),
  ('a message of 5001 characters', jsonb_build_object('message', repeat('x', 5001)), '23514'),
  ('a missing name', '{"customer_name": null}', '23502'),
  ('a list of addresses',
   '{"customer_email": "a@example.com,b@example.com"}', '23514'),
  ('an address with a line break',
   jsonb_build_object('customer_email', E'a@example.com\r\nBcc: b@example.com'), '23514'),
  ('an address with a space', '{"customer_email": "a b@example.com"}', '23514')
) v(label, change, code);
select throws_ok(
  pg_temp.call(pg_temp.event('refused'),
    pg_temp.payload('{"customer_email": "a@example.com, b@example.com"}')),
  '23514',
  'new row for relation "inquiries" violates check constraint "inquiries_customer_email_shape"',
  'a refused address is a check violation, which the webhook answers as an invalid payload');
select is(
  pg_temp.as_server(pg_temp.call(pg_temp.event('refused'), summary => v.summary)),
  to_jsonb('error ' || v.code), v.label || ' is refused')
from (values
  ('a summary that is not an object', '["J*** F***"]'::jsonb, '23514'),
  ('a summary of 1 kB or more', jsonb_build_object('name', repeat('x', 1024)), '23514'),
  ('a missing summary', null, '23502')
) v(label, summary, code);
select is(pg_temp.totals(), (select totals from before_invalid),
  'refused input leaves no inquiry and no orphan event behind');
select is(
  pg_temp.as_server(pg_temp.call(pg_temp.event('refused'))) -> 0 -> 'duplicate',
  'false'::jsonb, 'the event id of a refused delivery can be used again');

select is(
  pg_temp.as_server(pg_temp.call(pg_temp.event(v.key),
    pg_temp.payload(jsonb_build_object('customer_email', v.email)))) -> 0 -> 'duplicate',
  'false'::jsonb, 'a delivery from ' || v.email || ' is accepted')
from (values ('ampersand', 'a&b@example.com'), ('punycode', 'user@xn--e1afmkfd.xn--p1ai'))
  v(key, email);

-- The event, the inquiry and the draft are one transaction. No input can make the draft step
-- fail: the template gives a text of 1 to 599 characters for any names (110_reply_drafts), the
-- inquiry is new and so has no pending draft, and the company and inquiry are those just used.
-- So the failure is forced, with a trigger that lasts no longer than this transaction.
create function pg_temp.refuse_draft() returns trigger language plpgsql as $$
begin
  raise exception 'the draft cannot be written';
end $$;
create trigger refuse_draft before insert on public.reply_drafts
  for each row execute function pg_temp.refuse_draft();
create temp table before_atomic as select pg_temp.totals() as totals;
select is(
  pg_temp.as_server(pg_temp.call(pg_temp.event('atomic'),
    pg_temp.payload('{"customer_name": "Atomic Fixture"}'))),
  to_jsonb('error P0001'::text), 'a failure of the draft step reaches the caller');
select is(pg_temp.totals(), (select totals from before_atomic),
  'it leaves no event, inquiry or draft behind');
select is_empty(
  $$ select 1 from public.inbound_events where id = pg_temp.event('atomic')
     union all
     select 1 from public.inquiries where customer_name = 'Atomic Fixture' $$,
  'neither the event row nor the inquiry of that delivery exists');
drop trigger refuse_draft on public.reply_drafts;
select is(
  pg_temp.as_server(pg_temp.call(pg_temp.event('atomic'))) -> 0 -> 'duplicate',
  'false'::jsonb, 'the same event can then be delivered, as a first delivery');

-- The phone number is optional
select is(
  pg_temp.as_server(pg_temp.call(pg_temp.event(v.key), v.inquiry)) -> 0 -> 'duplicate',
  'false'::jsonb, 'a delivery with ' || v.label || ' is accepted')
from (values
  ('no phone key', 'no customer_phone key', pg_temp.payload() - 'customer_phone'),
  ('null phone', 'a null customer_phone', pg_temp.payload('{"customer_phone": null}'))
) v(key, label, inquiry);
select is(
  (select i.customer_phone from public.inbound_events e
   join public.inquiries i on i.id = e.inquiry_id
   where e.id = pg_temp.event(k)),
  null, 'the inquiry of the event with ' || k || ' has no phone number')
from unnest(array['no phone key', 'null phone']) k;

-- Who reads the delivery log
create temp table company_b_call as
select pg_temp.as_server(
  pg_temp.call(pg_temp.event('company b'), company => 'test-company-b')) as result;
select is(
  (select company_id from public.inbound_events where id = pg_temp.event('company b')),
  tests.company('b'), 'an event for company B is recorded for company B');
select results_eq(
  $$ select r.company_id, r.body from public.reply_drafts r
     where r.inquiry_id =
       (select (result -> 0 ->> 'inquiry_id')::uuid from company_b_call) $$,
  $$ values (tests.company('b'),
       private.sample_reply('appliance_repair', 'Jamie Fixture', 'Test Company B')) $$,
  'its draft belongs to company B and is signed with the name of company B');

create temp view events_of as
select co as company,
  (select tests.ids(variadic array_agg(e.id)) from public.inbound_events e
   where e.company_id = tests.company(co)) as ids
from unnest(array['a', 'b']) co;

create function pg_temp.is_office(label text) returns boolean language sql as $$
  select coalesce(tests.role_of(label) in ('admin', 'manager', 'dispatcher'), false)
$$;

select is(
  tests.read_as(w, 'select id from public.inbound_events'),
  (select ids from events_of where company = split_part(w, '_', 1)),
  tests.who(w) || ' reads the events of their own company and no other')
from tests.members() w where pg_temp.is_office(w);
select is(
  tests.read_as(w, 'select id from public.inbound_events'), '{}',
  tests.who(w) || ' reads no event')
from tests.signed_in() w where not pg_temp.is_office(w);
select is(
  tests.read_as('anon', 'select id from public.inbound_events'), 'error 42501',
  tests.who('anon') || ' cannot read events');
select is(
  pg_temp.as_server('select count(*)::int as total from public.inbound_events')
    -> 0 -> 'total',
  to_jsonb((select count(*)::int from public.inbound_events)),
  'the service role reads the delivery log');

-- Nobody writes it through the API
create temp table write_probe (verb text primary key, statement text not null);
insert into write_probe values
  ('insert', format(
    'insert into public.inbound_events (id, company_id, type, source, summary)
     values (gen_random_uuid(), %L, %L, %L, %L)',
    tests.company('a'), 'inquiry.created', 'website', '{}')),
  ('update', $$ update public.inbound_events set type = 'rewritten' $$),
  ('delete', 'delete from public.inbound_events');

select is(
  tests.attempt(w, p.statement, 'public.inbound_events'), '42501 unchanged',
  tests.who(w) || ' cannot ' || p.verb || ' events')
from (select 'anon' union all select tests.signed_in()) who(w), write_probe p;

create temp table events_before_server as
select tests.snapshot('public.inbound_events') as events;
select is(
  pg_temp.server_write(p.statement), 'error 42501',
  'the service role cannot ' || p.verb || ' events directly')
from write_probe p;
select is(tests.snapshot('public.inbound_events'), (select events from events_before_server),
  'the delivery log is unchanged after those attempts');

-- A retry after the draft was decided, when a new pending one would be allowed again.
select is(
  tests.read_as('a_manager', format(
    'select public.decide_reply_draft(%L, %L)',
    (select id from public.reply_drafts
     where inquiry_id = (select (result -> 0 ->> 'inquiry_id')::uuid from second_call)),
    'approved')),
  '{approved}', 'the draft of an ingested inquiry can be approved');
select is(
  pg_temp.as_server(pg_temp.call(pg_temp.event('second'))) -> 0 -> 'duplicate', 'true'::jsonb,
  'a retry after the decision is still a duplicate');
select results_eq(
  $$ select status::text from public.reply_drafts
     where inquiry_id = (select (result -> 0 ->> 'inquiry_id')::uuid from second_call) $$,
  $$ values ('approved') $$,
  'that retry drafts nothing new');
select is_empty(
  $$ select e.id from public.inbound_events e
     where e.inquiry_id is not null
       and (select count(*) from public.reply_drafts d where d.inquiry_id = e.inquiry_id) <> 1 $$,
  'every delivered event with an inquiry has exactly one draft');

-- Tenancy and removal
select throws_ok(
  format('update public.inbound_events set inquiry_id = %L where id = %L',
    tests.inquiry('b1'), pg_temp.event('first')),
  '23503', null, 'an event of company A cannot be linked to an inquiry of company B');

select is(
  tests.effect('a_manager',
    format('delete from public.inquiries where id = %L', pg_temp.first_inquiry()),
    format('select format(%L, count(*), count(inquiry_id), min(company_id::text))
            from public.inbound_events where id = %L', '%s %s %s', pg_temp.event('first'))),
  '1 0 ' || tests.company('a'),
  'deleting the inquiry keeps the event and only clears the link');
create temp table after_removal as select pg_temp.totals() as totals;
select is(
  pg_temp.as_server(pg_temp.call(pg_temp.event('first'))),
  jsonb_build_array(jsonb_build_object('inquiry_id', null, 'duplicate', true)),
  'a retry after the inquiry was deleted is still a duplicate, with no inquiry');
select is(pg_temp.totals(), (select totals from after_removal),
  'that retry does not bring the deleted inquiry back');

select * from finish();
rollback;
