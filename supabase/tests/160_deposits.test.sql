-- Deposits: who reads them, how the office requests, attaches, expires and releases one, what a
-- verified Stripe event does to it in every status, the deposit.paid event it emits, what can
-- never change afterwards, the job that a deposit keeps, and how the server claims and finishes
-- the outbound events.
begin;
select plan(712);
select tests.create_fixture();

-- Only this test's runs, so that each one can be told. All of it is rolled back.
delete from public.demo_runs;

-- Two subcontractors per company: 1 has a connected account, 2 has none.
create function pg_temp.sub(label text) returns uuid language sql as $$
  select (repeat(left(label, 1), 8) || '-6666-4000-8000-00000000000' || substr(label, 2))::uuid
$$;

insert into public.subcontractors (id, company_id, name, email, service_type, stripe_account_id)
values
  (pg_temp.sub('a1'), tests.company('a'), 'Alder Pipework', 'alder.pipework@example.com',
   'plumbing', 'acct_fixtureA'),
  (pg_temp.sub('a2'), tests.company('a'), 'Birch Electrics', 'birch.electrics@example.com',
   'electrical', null),
  (pg_temp.sub('b1'), tests.company('b'), 'Cedar Cleaning', 'cedar.cleaning@example.com',
   'cleaning', 'acct_fixtureB'),
  (pg_temp.sub('b2'), tests.company('b'), 'Dune Repairs', null, 'appliance_repair', null);

-- Helpers

create temp sequence fixture_n;
create temp sequence event_n;
grant usage on sequence event_n to service_role;

-- Deposit number n, its Checkout Session, PaymentIntent and payout.
create function pg_temp.dep(n bigint) returns uuid language sql as $$
  select ('dddddddd-7777-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

create function pg_temp.new_event() returns text language sql as $$
  select 'evt_fixture_' || nextval('pg_temp.event_n')
$$;

-- A deposit of 150.00 on a job of its own, written by the owner in any status; returns n.
create function pg_temp.make(
  p_status text default 'pending',
  p_co text default 'a',
  p_ids boolean default true,
  p_inquiry uuid default null
) returns bigint language plpgsql as $$
declare
  n bigint := nextval('pg_temp.fixture_n');
  job uuid;
begin
  insert into public.jobs (company_id, inquiry_id, title, service_type, address, status)
  values (tests.company(p_co), p_inquiry, 'Secret title ' || n, 'plumbing',
    '5 Hidden Way, Northbay', 'done')
  returning id into job;
  insert into public.deposits (id, company_id, job_id, subcontractor_id, amount_minor,
    fee_minor, currency, status, stripe_checkout_session_id, stripe_payout_id, requested_by,
    updated_at)
  -- updated_at starts in the past so that the maintenance trigger is observable.
  values (pg_temp.dep(n), tests.company(p_co), job, pg_temp.sub(p_co || '1'), 15000, 1500,
    'eur', p_status::public.deposit_status,
    case when p_ids then 'cs_test_fixture' || n end,
    case when p_ids then 'po_fixture' || n end,
    tests.uid(p_co || '_manager'), '2000-01-01');
  return n;
end $$;

create function pg_temp.status(n bigint) returns text language sql as $$
  select status::text from public.deposits where id = pg_temp.dep(n)
$$;

create function pg_temp.row_of(n bigint) returns jsonb language sql as $$
  select to_jsonb(d) from public.deposits d where d.id = pg_temp.dep(n)
$$;

create function pg_temp.session(n bigint, overrides jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object('id', 'cs_test_fixture' || n, 'object', 'checkout.session',
    'payment_status', 'paid', 'amount_total', 15000, 'currency', 'eur',
    'payment_intent', 'pi_fixture' || n) || overrides
$$;

create function pg_temp.payout(n bigint, overrides jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object('id', 'po_fixture' || n, 'object', 'payout', 'amount', 13500,
    'currency', 'eur') || overrides
$$;

-- The webhook's call: the outcome, or '<sqlstate> <message>'.
create function pg_temp.apply(
  event_id text,
  type text,
  account text,
  object jsonb
) returns text language plpgsql as $$
declare
  result text;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  begin
    result := public.apply_stripe_event(event_id, type, account, object);
  exception when others then
    result := sqlstate || ' ' || sqlerrm;
  end;
  -- Not tests.logout(): the service role has no right to use that schema.
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return result;
end $$;

-- What `statement` returns to `label`, 'null' for none, or '<sqlstate> <message>'.
create function pg_temp.call(label text, statement text) returns text
language plpgsql as $$
declare
  result text;
begin
  if label = 'anon' then perform tests.login_anon(); else perform tests.login_as(label); end if;
  begin
    execute statement into result;
    result := coalesce(result, 'null');
  exception when others then
    result := sqlstate || ' ' || sqlerrm;
  end;
  perform tests.logout();
  return result;
end $$;

-- A statement of the service role: 'done', or '<sqlstate>'.
create function pg_temp.as_server(statement text) returns text language plpgsql as $$
declare
  result text := 'done';
begin
  set local role service_role;
  begin
    execute statement;
  exception when others then
    result := sqlstate;
  end;
  reset role;
  return result;
end $$;

create function pg_temp.request(
  job uuid,
  sub text default 'a1',
  amount text default '15000',
  currency text default 'eur'
) returns text language sql as $$
  select format('select public.request_deposit(%L, %L, %L, %L)',
    job, pg_temp.sub(sub), amount, currency)
$$;

create function pg_temp.attach(n bigint, session text, intent text default null)
returns text language sql as $$
  select format('select public.attach_checkout_session(%L, %L, %L)',
    pg_temp.dep(n), session, intent)
$$;

create function pg_temp.expire(n bigint) returns text language sql as $$
  select format('select public.expire_deposit(%L)', pg_temp.dep(n))
$$;

create function pg_temp.release(n bigint, payout text) returns text language sql as $$
  select format('select public.release_deposit(%L, %L)', pg_temp.dep(n), payout)
$$;

create function pg_temp.set_job(n bigint, p_status text) returns void language sql as $$
  update public.jobs set status = p_status::public.job_status
  where id = (select job_id from public.deposits where id = pg_temp.dep(n))
$$;

-- Everything a deposit call or an event may write.
create function pg_temp.written() returns jsonb language sql as $$
  select jsonb_build_array(tests.snapshot('public.deposits'),
    tests.snapshot('public.outbound_events'))
$$;

create function pg_temp.may_manage(label text) returns boolean language sql as $$
  select coalesce(tests.role_of(label) in ('admin', 'manager'), false)
$$;

-- ---------------------------------------------------------------------------------------------
-- The tables
-- ---------------------------------------------------------------------------------------------

select has_table('public'::name, t::name, 'table public.' || t || ' exists')
from unnest(array['subcontractors', 'deposits', 'stripe_events', 'outbound_events']) t;
select enum_has_labels('public'::name, 'deposit_status'::name,
  array['pending', 'paid', 'released', 'paid_out', 'expired', 'failed'],
  'a deposit has one of six statuses');
select has_index('public'::name, t::name, i::name, 'table ' || t || ' has the index ' || i)
from (values
  ('deposits', 'deposits_one_active_per_job_idx'),
  ('deposits', 'deposits_company_id_job_id_idx'),
  ('deposits', 'deposits_company_id_subcontractor_id_idx'),
  ('deposits', 'deposits_company_id_created_at_idx'),
  ('stripe_events', 'stripe_events_object_id_idx'),
  ('outbound_events', 'outbound_events_company_id_created_at_idx'),
  ('outbound_events', 'outbound_events_pending_idx')
) v(t, i);

select col_type_is('public'::name, 'stripe_events'::name, 'object_id'::name, 'text',
  'a Stripe event keeps the id of its object');
select col_type_is('public'::name, 'deposits'::name, 'returned_at'::name,
  'timestamp with time zone', 'a deposit keeps when its payout was returned');

-- The table refuses what the functions would never write.
create temp table bad (what text, statement text, code text);
insert into bad
select v.what, format(
    'insert into public.deposits (company_id, job_id, subcontractor_id, amount_minor,
       fee_minor, currency, stripe_checkout_session_id, requested_by)
     values (%L, %L, %L, %s, %s, %L, %L, %L)',
    tests.company('a'), tests.job(v.job), pg_temp.sub(v.sub), v.amount, v.fee, v.currency,
    v.session, tests.uid('a_manager')), v.code
from (values
  ('an amount under 5.00', 'a_open', 'a1', 499, 49, 'eur', null::text, '23514'),
  ('an amount over 500.00', 'a_open', 'a1', 50001, 5000, 'eur', null, '23514'),
  ('a negative fee', 'a_open', 'a1', 500, -1, 'eur', null, '23514'),
  ('a fee of the whole amount', 'a_open', 'a1', 500, 500, 'eur', null, '23514'),
  ('a currency in capitals', 'a_open', 'a1', 500, 50, 'EUR', null, '23514'),
  ('a live mode session id', 'a_open', 'a1', 500, 50, 'eur', 'cs_live_abc', '23514'),
  ('a job of another company', 'b_open', 'a1', 500, 50, 'eur', null, '23503'),
  ('a subcontractor of another company', 'a_open', 'b1', 500, 50, 'eur', null, '23503')
) v(what, job, sub, amount, fee, currency, session, code);
select throws_ok(statement, code, null, 'the table refuses ' || what) from bad;

select throws_ok(
  format('insert into public.subcontractors (company_id, name, service_type, stripe_account_id)
          values (%L, ''X'', ''other'', %L)', tests.company('a'), v.account),
  v.code, null, 'the table refuses a subcontractor with ' || v.what)
from (values ('an id that is no account id', 'cus_abc', '23514'),
  ('the account of another one', 'acct_fixtureB', '23505')) v(what, account, code);

create temp table two as select pg_temp.make('pending') as n;
select throws_ok(
  format('insert into public.deposits (company_id, job_id, subcontractor_id, amount_minor,
            fee_minor, currency, status, requested_by)
          select company_id, job_id, subcontractor_id, amount_minor, fee_minor, currency, %L,
            requested_by
          from public.deposits where id = %L', s, pg_temp.dep((select n from two))),
  '23505', null, 'a job with an active deposit takes no second one that is ' || s)
from unnest(array['pending', 'paid', 'released']) s;

-- ---------------------------------------------------------------------------------------------
-- The functions
-- ---------------------------------------------------------------------------------------------

create temp table fn (signature text, returns text, caller text);
insert into fn values
  ('public.request_deposit(uuid,uuid,integer,text)', 'uuid', 'authenticated'),
  ('public.attach_checkout_session(uuid,text,text)', 'boolean', 'authenticated'),
  ('public.expire_deposit(uuid)', 'boolean', 'authenticated'),
  ('public.release_deposit(uuid,text)', 'boolean', 'authenticated'),
  ('public.apply_stripe_event(text,text,text,jsonb)', 'text', 'service_role'),
  ('public.set_subcontractor_account(uuid,text)', 'boolean', 'service_role'),
  ('public.claim_outbound_events(integer)', 'outbound_events', 'service_role'),
  ('public.finish_outbound_event(uuid,boolean,text)', 'boolean', 'service_role');

select is(
  (select p.prorettype::regtype::text from pg_proc p where p.oid = to_regprocedure(signature)),
  returns, signature || ' returns ' || returns)
from fn;
select ok(
  (select p.prosecdef and p.proconfig = array['search_path=""'] from pg_proc p
   where p.oid = to_regprocedure(signature)),
  signature || ' is security definer with an empty search_path')
from fn;
select is(
  (select array_agg(distinct a.grantee::regrole::text) from pg_proc p,
     lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
   where p.oid = to_regprocedure(signature) and a.grantee <> p.proowner),
  array[caller], signature || ' is executable by ' || caller || ' alone')
from fn;

-- ---------------------------------------------------------------------------------------------
-- Who reads and writes
-- ---------------------------------------------------------------------------------------------

create temp table seen as select pg_temp.make('paid', co) as n, co
from unnest(array['a', 'b']) co;
insert into public.outbound_events (company_id, type, payload)
select tests.company(co), 'deposit.paid', '{}' from unnest(array['a', 'b']) co;
insert into public.stripe_events (id, type, outcome)
values ('evt_fixture_seen', 'charge.refunded', 'ignored');

create temp view ids_of as
select co as company,
  (select tests.ids(variadic array_agg(s.id)) from public.subcontractors s
   where s.company_id = tests.company(co)) as subcontractors,
  (select tests.ids(variadic array_agg(d.id)) from public.deposits d
   where d.company_id = tests.company(co)) as deposits,
  (select tests.ids(variadic array_agg(o.id)) from public.outbound_events o
   where o.company_id = tests.company(co)) as outbound
from unnest(array['a', 'b']) co;

create function pg_temp.is_office(label text) returns boolean language sql as $$
  select coalesce(tests.role_of(label) in ('admin', 'manager', 'dispatcher'), false)
$$;

select is(
  tests.read_as(w, 'select id from public.subcontractors'
    || ' where company_id in (tests.company(''a''), tests.company(''b''))'),
  (select subcontractors from ids_of where company = split_part(w, '_', 1)),
  tests.who(w) || ' reads the subcontractors of their own company and no other')
from tests.members() w where pg_temp.is_office(w);
select is(
  tests.read_as(w, 'select id from public.deposits'),
  (select deposits from ids_of where company = split_part(w, '_', 1)),
  tests.who(w) || ' reads the deposits of their own company and no other')
from tests.members() w where pg_temp.is_office(w);
select is(
  tests.read_as(w, format('select id from public.%I', t)), '{}',
  tests.who(w) || ' reads nothing of ' || t)
from tests.signed_in() w, unnest(array['subcontractors', 'deposits']) t
where not pg_temp.is_office(w);
select is(
  tests.read_as(w, 'select id from public.outbound_events'),
  (select outbound from ids_of where company = split_part(w, '_', 1)),
  tests.who(w) || ' reads the outbound events of their own company and no other')
from tests.members() w where pg_temp.may_manage(w);
select is(
  tests.read_as(w, 'select id from public.outbound_events'), '{}',
  tests.who(w) || ' reads no outbound event')
from tests.signed_in() w where not pg_temp.may_manage(w);
select is(
  tests.read_as(w, 'select id from public.stripe_events'), 'error 42501',
  tests.who(w) || ' cannot read stripe_events')
from (select 'anon' union all select tests.signed_in()) who(w);
select is(
  tests.read_as('anon', format('select id from public.%I', t)), 'error 42501',
  tests.who('anon') || ' cannot read ' || t)
from unnest(array['subcontractors', 'deposits', 'outbound_events']) t;

select table_privs_are('public', t, r, array['SELECT'],
  'the ' || r || ' role may only select ' || t)
from unnest(array['subcontractors', 'deposits', 'outbound_events']) t,
     unnest(array['authenticated', 'service_role']) r;
select table_privs_are('public', 'stripe_events', r, array[]::text[],
  'the ' || r || ' role holds nothing on stripe_events')
from unnest(array['anon', 'authenticated', 'service_role']) r;
select table_privs_are('public', t, 'anon', array[]::text[],
  'the anon role holds nothing on ' || t)
from unnest(array['subcontractors', 'deposits', 'outbound_events']) t;
select ok(not has_any_column_privilege(r, 'public.' || t, 'insert, update'),
  'the ' || r || ' role cannot write even a single column of ' || t)
from unnest(array['anon', 'authenticated', 'service_role']) r,
     unnest(array['subcontractors', 'deposits', 'stripe_events', 'outbound_events']) t;

-- Behaviour, not only grants: every direct write fails and changes nothing.
create temp table write_probe (target text, verb text, statement text not null);
insert into write_probe values
  ('subcontractors', 'insert into', format(
    'insert into public.subcontractors (company_id, name, service_type)
     values (%L, ''X'', ''other'')', tests.company('a'))),
  ('subcontractors', 'update',
    $$ update public.subcontractors set stripe_account_id = 'acct_taken' $$),
  ('subcontractors', 'delete from', 'delete from public.subcontractors'),
  ('deposits', 'insert into', format(
    'insert into public.deposits (company_id, job_id, subcontractor_id, amount_minor,
       fee_minor, currency, requested_by) values (%L, %L, %L, 500, 50, ''eur'', %L)',
    tests.company('a'), tests.job('a_open'), pg_temp.sub('a1'), tests.uid('a_manager'))),
  ('deposits', 'update', $$ update public.deposits set status = 'paid_out' $$),
  ('deposits', 'delete from', 'delete from public.deposits'),
  ('stripe_events', 'insert into',
    $$ insert into public.stripe_events (id, type, outcome)
       values ('evt_forged', 'payout.paid', 'applied') $$),
  ('stripe_events', 'update', $$ update public.stripe_events set outcome = 'applied' $$),
  ('stripe_events', 'delete from', 'delete from public.stripe_events'),
  ('outbound_events', 'insert into', format(
    'insert into public.outbound_events (company_id, type, payload)
     values (%L, ''deposit.paid'', ''{}'')', tests.company('a'))),
  ('outbound_events', 'update',
    $$ update public.outbound_events set status = 'delivered' $$),
  ('outbound_events', 'delete from', 'delete from public.outbound_events');

select is(
  tests.attempt(w, p.statement, ('public.' || p.target)::regclass), '42501 unchanged',
  tests.who(w) || ' cannot ' || p.verb || ' ' || p.target || ' directly')
from (select 'anon' union all select tests.signed_in()) who(w), write_probe p;
select is(pg_temp.as_server(statement), '42501',
  'the service role cannot ' || verb || ' ' || target || ' directly')
from write_probe;

-- ---------------------------------------------------------------------------------------------
-- request_deposit
-- ---------------------------------------------------------------------------------------------

delete from public.deposits;
delete from public.outbound_events;
delete from public.stripe_events;

create temp table before_refusals as select pg_temp.written() as w;
select is(pg_temp.call(w, pg_temp.request(tests.job('a_tech1'))), 'null',
  tests.who(w) || ' gets null, as for a job that does not exist')
from tests.signed_in() w
where w not in ('a_admin', 'a_manager');
select is(pg_temp.call('anon', pg_temp.request(tests.job('a_tech1'))),
  '42501 permission denied for function request_deposit',
  'an anonymous visitor cannot execute request_deposit');
select is(pg_temp.call('a_manager', pg_temp.request(gen_random_uuid())), 'null',
  'an unknown job gives null');
select is(pg_temp.call('a_manager', pg_temp.request(tests.job('b_open'), 'b1')), 'null',
  'a manager of A gets null for a job of B');
select is(pg_temp.call('a_manager', pg_temp.request(tests.job('a_open'), 'b1')), 'null',
  'a subcontractor of another company is not found');
select is(pg_temp.call('a_manager', pg_temp.request(tests.job('a_open'), 'a9')), 'null',
  'nor is one that does not exist');
select is(pg_temp.call('a_manager', pg_temp.request(tests.job('a_open'), 'a2')),
  '23514 subcontractor has no connected account',
  'a subcontractor without a connected account is refused');
update public.jobs set status = 'cancelled' where id = tests.job('a_tech2');
select is(pg_temp.call('a_manager', pg_temp.request(tests.job('a_tech2'))),
  '23514 job is cancelled', 'a cancelled job takes no deposit');
select is(pg_temp.call('a_dispatcher', pg_temp.request(tests.job('a_tech2'))), 'null',
  'and whoever may not request one learns nothing of its status');

select matches(
  pg_temp.call('a_manager', pg_temp.request(tests.job('a_open'), 'a1', v.amount, v.currency)),
  '^' || v.code || ' ', v.what || ' is refused')
from (values
  ('an amount of 4.99', '499', 'eur', '23514'),
  ('an amount of 500.01', '50001', 'eur', '23514'),
  ('a negative amount', '-500', 'eur', '23514'),
  ('an amount of zero', '0', 'eur', '23514'),
  ('the largest integer', '2147483647', 'eur', '23514'),
  ('a fraction of a minor unit', '500.5', 'eur', '22P02'),
  ('no amount', null, 'eur', '23502'),
  ('a currency in capitals', '500', 'EUR', '23514'),
  ('a currency of two letters', '500', 'eu', '23514'),
  ('a currency of four letters', '500', 'euro', '23514')
) v(what, amount, currency, code);
select is(pg_temp.written(), (select w from before_refusals), 'no refused call wrote anything');

create temp table asked as
select pg_temp.call('a_manager', pg_temp.request(tests.job('a_tech1'))) as id;
select results_eq(
  $$ select company_id, job_id, subcontractor_id, amount_minor, fee_minor, currency,
       status::text, requested_by, stripe_checkout_session_id, stripe_payment_intent_id,
       stripe_payout_id, paid_at, released_at, released_by, paid_out_at
     from public.deposits where id = (select id::uuid from asked) $$,
  $$ values (tests.company('a'), tests.job('a_tech1'), pg_temp.sub('a1'), 15000, 1500, 'eur',
       'pending', tests.uid('a_manager'), null::text, null::text, null::text,
       null::timestamptz, null::timestamptz, null::uuid, null::timestamptz) $$,
  'a manager requests a deposit: pending, with the fee computed and the requester');
select is(pg_temp.call('a_manager', pg_temp.request(tests.job('a_tech1'))),
  '23505 duplicate key value violates unique constraint "deposits_one_active_per_job_idx"',
  'a second request for the job is refused while the first is active');

select matches(
  pg_temp.call('a_admin', pg_temp.request(tests.job('a_open'), 'a1', '500')),
  '^[0-9a-f-]{36}$', 'an admin requests a deposit of the smallest amount');
select results_eq(
  $$ select amount_minor, fee_minor, requested_by from public.deposits
     where job_id = tests.job('a_open') $$,
  $$ values (500, 50, tests.uid('a_admin')) $$, 'with a fee of a tenth');

-- The fee is a tenth, rounded down.
create function pg_temp.fee_of(amount int) returns int language plpgsql as $$
declare
  made uuid;
  fee int;
begin
  delete from public.deposits where job_id = tests.job('a_open');
  made := pg_temp.call('a_manager',
    pg_temp.request(tests.job('a_open'), 'a1', amount::text))::uuid;
  select d.fee_minor into fee from public.deposits d where d.id = made;
  return fee;
end $$;
select is(pg_temp.fee_of(v.amount), v.fee, 'the fee of ' || v.amount || ' is ' || v.fee)
from (values (509, 50), (999, 99), (50000, 5000)) v(amount, fee);

-- What frees the job again, and what does not.
create temp table refill as
select v.status, v.expected, v.what, pg_temp.make(v.status) as n
from (values
  ('expired', '^[0-9a-f-]{36}$', 'takes a new one'),
  ('failed', '^[0-9a-f-]{36}$', 'takes a new one'),
  ('paid_out', '^[0-9a-f-]{36}$', 'takes a new one'),
  ('paid', '^23505 ', 'takes no other'),
  ('released', '^23505 ', 'takes no other')
) v(status, expected, what);
select matches(
  pg_temp.call('a_manager', pg_temp.request(d.job_id)), r.expected,
  'after a deposit that is ' || r.status || ' the job ' || r.what)
from refill r join public.deposits d on d.id = pg_temp.dep(r.n)
order by r.n;

-- Twenty requests of a company a day, whatever became of them.
delete from public.deposits;
create function pg_temp.request_and_expire(times int) returns int language plpgsql as $$
declare
  answer text;
  made int := 0;
begin
  for i in 1..times loop
    answer := pg_temp.call('a_manager', pg_temp.request(tests.job('a_open')));
    if answer !~ '^[0-9a-f-]{36}$' then return made; end if;
    perform pg_temp.call('a_manager', format('select public.expire_deposit(%L)', answer));
    made := made + 1;
  end loop;
  return made;
end $$;

-- Deposits of yesterday, up to a second before midnight UTC, are not of today.
insert into public.deposits (company_id, job_id, subcontractor_id, amount_minor, fee_minor,
  currency, status, requested_by, created_at)
select tests.company('a'), tests.job('a_open'), pg_temp.sub('a1'), 500, 50, 'eur', 'expired',
  tests.uid('a_manager'),
  (date_trunc('day', now() at time zone 'utc') at time zone 'utc') - interval '1 second'
from generate_series(1, 25);

select is(pg_temp.request_and_expire(20), 20, 'a company makes 20 requests in a day');
select is(pg_temp.call('a_manager', pg_temp.request(tests.job('a_open'))),
  'P0003 daily deposit limit reached', 'the 21st is refused');
select is(pg_temp.call('a_admin', pg_temp.request(tests.job('a_tech1'))),
  'P0003 daily deposit limit reached', 'for every job and requester of the company');
select matches(pg_temp.call('b_manager', pg_temp.request(tests.job('b_open'), 'b1')),
  '^[0-9a-f-]{36}$', 'while the other company is not affected');

-- ---------------------------------------------------------------------------------------------
-- attach_checkout_session
-- ---------------------------------------------------------------------------------------------

delete from public.deposits;
create temp table attached as select pg_temp.make('pending', 'a', false) as n;

select is(
  pg_temp.call(w, pg_temp.attach((select n from attached), 'cs_test_fixtureX')), 'false',
  tests.who(w) || ' cannot attach a session')
from tests.signed_in() w
where w not in ('a_admin', 'a_manager');
select is(pg_temp.call('b_manager', pg_temp.attach((select n from attached), 'nonsense')),
  'false', 'and learns nothing from a malformed id');
select is(pg_temp.call('anon', pg_temp.attach((select n from attached), 'cs_test_fixtureX')),
  '42501 permission denied for function attach_checkout_session',
  'an anonymous visitor cannot execute attach_checkout_session');
select matches(
  pg_temp.call('a_manager', pg_temp.attach((select n from attached), v.session, v.intent)),
  '^23514 ', v.what || ' is refused')
from (values
  ('a session id of another kind', 'sess_abc', null),
  ('a session id of live mode', 'cs_live_abc', null),
  ('a session id with markup', 'cs_test_<b>', null),
  ('an empty session id', '', null),
  ('no session id', null, 'pi_fixtureX'),
  ('a payment intent id of another kind', 'cs_test_fixtureX', 'ch_abc'),
  ('a payment intent id with a dash', 'cs_test_fixtureX', 'pi_a-b')
) v(what, session, intent);
select is(pg_temp.row_of((select n from attached)) -> 'stripe_checkout_session_id',
  'null'::jsonb, 'none of those attached anything');

select is(pg_temp.call('a_manager',
    pg_temp.attach((select n from attached), 'cs_test_fixtureX', 'pi_fixtureX')), 'true',
  'a manager attaches the session and the payment intent');
select results_eq(
  $$ select stripe_checkout_session_id, stripe_payment_intent_id, status::text
     from public.deposits where id = pg_temp.dep((select n from attached)) $$,
  $$ values ('cs_test_fixtureX', 'pi_fixtureX', 'pending') $$,
  'both are stored and the deposit is still pending');
select is(pg_temp.call('a_manager',
    pg_temp.attach((select n from attached), 'cs_test_fixtureY')), 'false',
  'a deposit takes one session only');

create temp table other as select pg_temp.make('pending', 'a', false) as n;
select matches(pg_temp.call('a_manager',
    pg_temp.attach((select n from other), 'cs_test_fixtureX')), '^23505 ',
  'a session belongs to one deposit');
select is(pg_temp.call('a_admin', format('select public.attach_checkout_session(%L, %L)',
    pg_temp.dep((select n from other)), 'cs_fixtureZ')), 'true',
  'an admin attaches one, and the payment intent is optional');
select is(pg_temp.call('a_manager',
    pg_temp.attach(pg_temp.make(s, 'a', false), 'cs_test_late' || replace(s, '_', ''))), 'false',
  'a deposit that is ' || s || ' takes no session')
from unnest(array['paid', 'released', 'paid_out', 'expired', 'failed']) s;

-- ---------------------------------------------------------------------------------------------
-- expire_deposit
-- ---------------------------------------------------------------------------------------------

create temp table expiring as select pg_temp.make('pending', 'a', false) as n;
select is(pg_temp.call(w, pg_temp.expire((select n from expiring))), 'false',
  tests.who(w) || ' cannot expire a deposit')
from tests.signed_in() w
where w not in ('a_admin', 'a_manager');
select is(pg_temp.call('anon', pg_temp.expire((select n from expiring))),
  '42501 permission denied for function expire_deposit',
  'an anonymous visitor cannot execute expire_deposit');
select is(pg_temp.status((select n from expiring)), 'pending', 'it is still pending');
select is(pg_temp.call('a_manager', pg_temp.expire((select n from expiring))), 'true',
  'a manager expires a pending deposit without a session');
select is(pg_temp.status((select n from expiring)), 'expired', 'which is then expired');
select is(pg_temp.call('a_manager', pg_temp.expire((select n from expiring))), 'false',
  'once');
select is(pg_temp.call('a_admin', pg_temp.expire(pg_temp.make('pending', 'a', false))), 'true',
  'an admin expires one too');
select is(pg_temp.call('a_manager', pg_temp.expire(pg_temp.make(s, 'a', false))), 'false',
  'a deposit that is ' || s || ' cannot be expired')
from unnest(array['paid', 'released', 'paid_out', 'failed']) s;

-- With a session the customer can still pay, so only Stripe's own expiry ends the deposit.
create temp table payable as select pg_temp.make('pending', 'a', false) as n;
select is(pg_temp.call('a_manager',
    pg_temp.attach((select n from payable), 'cs_test_payable')), 'true',
  'a session is attached to another one');
select is(pg_temp.call(w, pg_temp.expire((select n from payable))), 'false',
  tests.who(w) || ' cannot expire a deposit that has a session')
from unnest(array['a_admin', 'a_manager']) w;
select is(pg_temp.status((select n from payable)), 'pending', 'which stays pending');
select is(pg_temp.apply('evt_fixture_payable', 'checkout.session.expired', null,
    '{"id": "cs_test_payable"}'), 'applied', 'until Stripe reports the session expired');
select is(pg_temp.status((select n from payable)), 'expired', 'and then it is');

-- ---------------------------------------------------------------------------------------------
-- release_deposit
-- ---------------------------------------------------------------------------------------------

create temp table held as select pg_temp.make('paid', 'a', false) as n;

select is(pg_temp.call(w, pg_temp.release((select n from held), 'po_fixtureR')), 'false',
  tests.who(w) || ' cannot release a deposit')
from tests.signed_in() w
where w not in ('a_admin', 'a_manager');
select is(pg_temp.call('anon', pg_temp.release((select n from held), 'po_fixtureR')),
  '42501 permission denied for function release_deposit',
  'an anonymous visitor cannot execute release_deposit');

create function pg_temp.release_while(n bigint, job_status text) returns text
language plpgsql as $$
declare
  answer text;
begin
  perform pg_temp.set_job(n, job_status);
  answer := pg_temp.call('a_manager', pg_temp.release(n, 'po_fixtureR'));
  perform pg_temp.set_job(n, 'done');
  return answer;
end $$;
select is(pg_temp.release_while((select n from held), s), '23514 job is not done',
  'a deposit is not released while the job is ' || s)
from unnest(array['scheduled', 'assigned', 'in_progress', 'cancelled']) s;

select matches(pg_temp.call('a_manager', pg_temp.release((select n from held), v.payout)),
  '^23514 ', v.what || ' is refused')
from (values ('a payout id of another kind', 'tr_abc'), ('a payout id with a dash', 'po_a-b'),
  ('an empty payout id', ''), ('no payout id', null)) v(what, payout);
select is(pg_temp.status((select n from held)), 'paid', 'it is still held');

select is(pg_temp.call('a_manager', pg_temp.release((select n from held), 'po_fixtureR')),
  'true', 'a manager releases it once the job is done');
select results_eq(
  $$ select status::text, stripe_payout_id, released_by, released_at = now()
     from public.deposits where id = pg_temp.dep((select n from held)) $$,
  $$ values ('released', 'po_fixtureR', tests.uid('a_manager'), true) $$,
  'with the payout, who released it and when');
select is(pg_temp.call('a_manager', pg_temp.release((select n from held), 'po_fixtureS')),
  'false', 'it cannot be released twice');
select matches(pg_temp.call('a_admin',
    pg_temp.release(pg_temp.make('paid', 'a', false), 'po_fixtureR')), '^23505 ',
  'a payout id already used by another deposit is refused');
select is(pg_temp.call('a_admin',
    pg_temp.release(pg_temp.make('paid', 'a', false), 'po_fixtureT')), 'true',
  'an admin releases one too');
select is(pg_temp.call('a_manager',
    pg_temp.release(pg_temp.make(s, 'a', false), 'po_never' || replace(s, '_', ''))), 'false',
  'a deposit that is ' || s || ' cannot be released')
from unnest(array['pending', 'released', 'paid_out', 'expired', 'failed']) s;

-- ---------------------------------------------------------------------------------------------
-- apply_stripe_event: every event in every status
-- ---------------------------------------------------------------------------------------------

delete from public.deposits;
delete from public.outbound_events;
delete from public.stripe_events;

select is(pg_temp.call(w, format(
    'select public.apply_stripe_event(%L, %L, null, %L)', 'evt_forged', 'payout.paid', '{}')),
  '42501 permission denied for function apply_stripe_event',
  tests.who(w) || ' cannot execute apply_stripe_event')
from (select 'anon' union all select tests.signed_in()) who(w);

-- Which statuses each event moves a deposit from, and where to.
create temp table event_kind (event text primary key, type text, moves jsonb, outcome text);
insert into event_kind values
  ('completed and paid', 'checkout.session.completed', '{"pending": "paid"}', 'out_of_order'),
  ('completed, not yet paid', 'checkout.session.completed', '{}', 'ignored'),
  ('async_payment_succeeded', 'checkout.session.async_payment_succeeded',
   '{"pending": "paid"}', 'out_of_order'),
  ('async_payment_failed', 'checkout.session.async_payment_failed', '{"pending": "failed"}',
   'out_of_order'),
  ('expired', 'checkout.session.expired', '{"pending": "expired"}', 'out_of_order'),
  ('payout.paid', 'payout.paid', '{"released": "paid_out"}', 'out_of_order'),
  ('payout.failed', 'payout.failed', '{"released": "paid", "paid_out": "paid"}',
   'out_of_order'),
  ('unknown type', 'charge.refunded', '{}', 'ignored');

-- '<outcome>, <status afterwards>', with a mark when a refused event changed anything else.
create function pg_temp.moved(p_status text, p_event text) returns text language plpgsql as $$
declare
  n bigint := pg_temp.make(p_status);
  k event_kind;
  before jsonb := pg_temp.row_of(n);
  outcome text;
begin
  select * into k from event_kind e where e.event = p_event;
  outcome := pg_temp.apply(pg_temp.new_event(), k.type,
    case when k.type like 'payout.%' then 'acct_fixtureA' end,
    case
      when k.type like 'payout.%' then pg_temp.payout(n)
      when p_event = 'completed, not yet paid'
        then pg_temp.session(n, '{"payment_status": "unpaid"}')
      else pg_temp.session(n)
    end);
  return format('%s, %s%s', outcome, pg_temp.status(n),
    case when outcome <> 'applied' and pg_temp.row_of(n) <> before then ' CHANGED' end);
end $$;

select is(
  pg_temp.moved(s::text, k.event),
  format('%s, %s',
    case when k.moves ? s::text then 'applied' else k.outcome end,
    coalesce(k.moves ->> s::text, s::text)),
  k.event || ' on a deposit that is ' || s)
from unnest(enum_range(null::public.deposit_status)) s, event_kind k;

select is(
  (select count(*)::int from public.outbound_events), 2,
  'the two events that marked a deposit paid emitted one outbound event each, no other one did');
select is(
  (select count(*)::int from public.stripe_events), 48, 'every event is recorded');
select results_eq(
  'select outcome, count(*)::int from public.stripe_events group by 1 order by 1',
  $$ values ('applied', 7), ('ignored', 12), ('out_of_order', 29) $$,
  'with its outcome');

-- ---------------------------------------------------------------------------------------------
-- apply_stripe_event: what it stores, duplicates, mismatches, unknown objects
-- ---------------------------------------------------------------------------------------------

delete from public.outbound_events;
delete from public.stripe_events;
delete from public.demo_runs;

-- One deposit on a job with an inquiry (Robin Sample).
create temp table flow as
select pg_temp.make('pending', 'a', true, tests.inquiry('a1')) as n;

select is(pg_temp.apply('evt_fixture_paid', 'checkout.session.completed', null,
    pg_temp.session((select n from flow), '{"currency": "EUR"}')), 'applied',
  'a paid session applies, whatever the case of the currency');
select results_eq(
  $$ select status::text, paid_at = now(), stripe_payment_intent_id
     from public.deposits where id = pg_temp.dep((select n from flow)) $$,
  $$ select 'paid', true, 'pi_fixture' || n from flow $$,
  'the deposit is paid, with the time and the payment intent of the event');
select results_eq(
  $$ select id, type, account, object_id, outcome, received_at = now()
     from public.stripe_events $$,
  $$ select 'evt_fixture_paid', 'checkout.session.completed', null::text, 'cs_test_fixture' || n,
       'applied', true from flow $$,
  'the event is recorded, with the id of its object');

-- The outbound event
select results_eq(
  $$ select company_id, type, status, attempts, last_error, delivered_at
     from public.outbound_events $$,
  $$ values (tests.company('a'), 'deposit.paid', 'pending', 0, null::text,
       null::timestamptz) $$,
  'one outbound event waits for delivery');
select is(
  (select payload - 'occurred_at' from public.outbound_events),
  (select jsonb_build_object(
     'id', o.id, 'type', 'deposit.paid', 'version', 1, 'source', 'ops-app',
     'data', jsonb_build_object('deposit_id', d.id, 'job_id', d.job_id,
       'company', 'test-company-a', 'amount_minor', 15000, 'fee_minor', 1500,
       'currency', 'eur', 'customer', 'R*** S***'))
   from public.outbound_events o, public.deposits d
   where d.id = pg_temp.dep((select n from flow))),
  'its payload names the deposit, the job, the company, the money and the masked customer');
select matches(
  (select payload ->> 'occurred_at' from public.outbound_events),
  '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$', 'and the time in ISO 8601, UTC');
select is(
  (select (payload ->> 'occurred_at')::timestamptz from public.outbound_events),
  date_trunc('milliseconds', now()), 'which is the time of the event');
select doesnt_match(
  (select payload::text from public.outbound_events),
  'Robin|Sample|@|555-|Secret title|Hidden Way|Alder',
  'it carries no name, address, phone number or title');

-- Duplicates
create temp table after_paid as select pg_temp.written() as w,
  tests.snapshot('public.stripe_events') as events,
  (select count(*) from public.demo_runs) as runs;
select is(pg_temp.apply('evt_fixture_paid', 'checkout.session.completed', null,
    pg_temp.session((select n from flow))), 'duplicate', 'the same event again is a duplicate');
select is(pg_temp.apply('evt_fixture_paid', 'checkout.session.expired', 'acct_fixtureA',
    pg_temp.session((select n from flow), '{"amount_total": 1}')), 'duplicate',
  'and so is any other delivery under its id');
select is(pg_temp.written(), (select w from after_paid),
  'a duplicate changes no deposit and emits nothing');
select is(tests.snapshot('public.stripe_events'), (select events from after_paid),
  'and leaves the record of the first delivery');
select is((select count(*) from public.demo_runs), (select runs from after_paid),
  'and is not a run');

-- Another event for the same payment
select is(pg_temp.apply('evt_fixture_again', 'checkout.session.async_payment_succeeded', null,
    pg_temp.session((select n from flow))), 'out_of_order',
  'a second success under a new id is out of order');
select is((select count(*)::int from public.outbound_events), 1, 'and emits no second event');

-- Without an inquiry there is no customer; without a payment intent the stored one stays.
create temp table bare as select pg_temp.make('pending') as n;
update public.deposits set stripe_payment_intent_id = 'pi_fixtureKept'
where id = pg_temp.dep((select n from bare));
select is(pg_temp.apply(pg_temp.new_event(), 'checkout.session.async_payment_succeeded', null,
    pg_temp.session((select n from bare)) - 'payment_intent'), 'applied',
  'a delayed payment that succeeds applies');
select is(
  (select stripe_payment_intent_id from public.deposits
   where id = pg_temp.dep((select n from bare))),
  'pi_fixtureKept', 'the payment intent stored before stays');
select is(
  (select o.payload #> '{data,customer}' from public.outbound_events o
   where o.payload #>> '{data,deposit_id}' = pg_temp.dep((select n from bare))::text),
  'null'::jsonb, 'the customer of a job without an inquiry is null');
create temp table odd as select pg_temp.make('pending') as n;
select is(pg_temp.apply(pg_temp.new_event(), 'checkout.session.completed', null,
    pg_temp.session((select n from odd), '{"payment_intent": {"id": "pi_expanded"}}')),
  'applied', 'a payment intent that is not an id does not stop the payment');
select is(pg_temp.row_of((select n from odd)) -> 'stripe_payment_intent_id', 'null'::jsonb,
  'and is not stored');

-- Mismatches change nothing
create temp table wrong as
select pg_temp.make('pending') as pending, pg_temp.make('released') as released;
create temp table before_wrong as select pg_temp.written() as w;

select is(pg_temp.apply(pg_temp.new_event(), t.type, null,
    case when v.overrides is null then pg_temp.session(wrong.pending) - v.remove
      else pg_temp.session(wrong.pending, v.overrides) end),
  'mismatch', t.type || ' with ' || v.what || ' is a mismatch')
from wrong,
  unnest(array['checkout.session.completed', 'checkout.session.async_payment_succeeded'])
    t(type),
  (values
    ('another amount', '{"amount_total": 14999}'::jsonb, null),
    ('the amount as text', '{"amount_total": "15000"}', null),
    ('no amount', null, 'amount_total'),
    ('another currency', '{"currency": "usd"}', null),
    ('no currency', null, 'currency')
  ) v(what, overrides, remove);

select is(pg_temp.apply(pg_temp.new_event(), t.type, v.account,
    pg_temp.payout(wrong.released, v.overrides)),
  'mismatch', t.type || ' with ' || v.what || ' is a mismatch')
from wrong, unnest(array['payout.paid', 'payout.failed']) t(type),
  (values
    ('the account of another subcontractor', 'acct_fixtureB', '{}'::jsonb),
    ('no account', null, '{}'),
    ('the amount before the fee', 'acct_fixtureA', '{"amount": 15000}'),
    ('another currency', 'acct_fixtureA', '{"currency": "usd"}')
  ) v(what, account, overrides);

select is(pg_temp.written(), (select w from before_wrong), 'no mismatch changed anything');
select is(
  (select count(*)::int from public.stripe_events where outcome = 'mismatch'), 18,
  'every mismatch is recorded');

-- A payout object that carries no amount or currency is judged by its id and account.
select is(pg_temp.apply(pg_temp.new_event(), 'payout.paid', 'acct_fixtureA',
    pg_temp.payout((select released from wrong)) - 'amount' - 'currency'), 'applied',
  'a payout without amount and currency applies');

-- Unknown objects
create temp table before_unknown as select pg_temp.written() as w;
select is(pg_temp.apply(pg_temp.new_event(), v.type, 'acct_fixtureA', v.object), 'ignored',
  v.what || ' is ignored')
from (values
  ('a session nobody asked for', 'checkout.session.completed',
   '{"id": "cs_test_unknown", "payment_status": "paid"}'::jsonb),
  ('an expiry of an unknown session', 'checkout.session.expired',
   '{"id": "cs_test_unknown"}'),
  ('a payout nobody made', 'payout.paid', '{"id": "po_unknown"}'),
  ('an object without an id', 'checkout.session.expired', '{}'),
  ('an object that is not one', 'payout.failed', '"text"'),
  ('no object', 'payout.paid', null)
) v(what, type, object);
select is(pg_temp.written(), (select w from before_unknown), 'none of those changed anything');

select is(pg_temp.apply('evt_fixture_object', 'charge.refunded', null, '{"id": "ch_fixture"}'),
  'ignored', 'an event of an unknown type');
select is((select object_id from public.stripe_events where id = 'evt_fixture_object'),
  'ch_fixture', 'keeps the id of its object too');
select is(pg_temp.apply('evt_fixture_noid', 'charge.refunded', null, '{}'), 'ignored',
  'and one whose object has no id');
select is((select object_id from public.stripe_events where id = 'evt_fixture_noid'), null,
  'keeps none');

-- What is refused outright
create temp table before_refused as select tests.snapshot('public.stripe_events') as events;
select is(pg_temp.apply(v.id, 'payout.paid', null, '{}'), '22023 invalid event id',
  v.what || ' is refused')
from (values
  ('an event id of another kind', 'ch_abc'),
  ('an event id without a body', 'evt_'),
  ('an event id with a dash', 'evt_a-b'),
  ('an event id of 256 characters', 'evt_' || repeat('a', 252)),
  ('no event id', null)
) v(what, id);
select matches(pg_temp.apply('evt_fixture_long', repeat('t', 101), null, '{}'), '^23514 ',
  'a type over 100 characters is refused');
select matches(pg_temp.apply('evt_fixture_none', null, null, '{}'), '^23502 ',
  'an event without a type is refused');
select matches(pg_temp.apply('evt_fixture_acct', 'payout.paid', repeat('a', 256), '{}'),
  '^23514 ', 'an account over 255 characters is refused');
select matches(pg_temp.apply('evt_fixture_obj', 'payout.paid', null,
    jsonb_build_object('id', repeat('o', 256))),
  '^23514 ', 'an object id over 255 characters is refused');
select is(tests.snapshot('public.stripe_events'), (select events from before_refused),
  'nothing refused is recorded, so it can be delivered again');

-- A failed payout can be released again.
create temp table retry as select pg_temp.make('released') as n;
select is(pg_temp.apply(pg_temp.new_event(), 'payout.failed', 'acct_fixtureA',
    pg_temp.payout((select n from retry))), 'applied', 'a payout fails');
select results_eq(
  $$ select status::text, stripe_payout_id, released_at, released_by
     from public.deposits where id = pg_temp.dep((select n from retry)) $$,
  $$ values ('paid', null::text, null::timestamptz, null::uuid) $$,
  'the deposit is held again, with the release cleared');
select is(pg_temp.row_of((select n from retry)) -> 'returned_at', 'null'::jsonb,
  'a payout that failed before it was paid is not a return');
select is(pg_temp.apply(pg_temp.new_event(), 'payout.paid', 'acct_fixtureA',
    pg_temp.payout((select n from retry))), 'ignored',
  'a late event of the failed payout finds nothing');
select is(pg_temp.call('a_manager', pg_temp.release((select n from retry), 'po_fixtureAgain')),
  'true', 'it is released again');
select is(pg_temp.apply(pg_temp.new_event(), 'payout.paid', 'acct_fixtureA',
    pg_temp.payout((select n from retry), '{"id": "po_fixtureAgain"}')), 'applied',
  'and the new payout pays it out');
select results_eq(
  $$ select status::text, paid_out_at = now() from public.deposits
     where id = pg_temp.dep((select n from retry)) $$,
  $$ values ('paid_out', true) $$, 'with the time');
select is(
  (select count(*)::int from public.outbound_events
   where payload #>> '{data,deposit_id}' = pg_temp.dep((select n from retry))::text), 0,
  'a failed payout does not announce the payment again');

select is(
  (select count(*)::int from (
     select payload #>> '{data,deposit_id}' from public.outbound_events
     group by 1 having count(*) > 1) twice), 0,
  'no deposit has two outbound events');

-- ---------------------------------------------------------------------------------------------
-- A payout event that arrives before the release has stored the payout id
-- ---------------------------------------------------------------------------------------------

delete from public.demo_runs;

-- Status, payout id, who released it, and whether it was released and paid out just now.
create function pg_temp.payout_state(n bigint) returns text language sql as $$
  select concat_ws(' ', d.status, coalesce(d.stripe_payout_id, '-'),
    case
      when d.released_by = tests.uid('a_manager') then 'by-manager'
      else coalesce(d.released_by::text, '-')
    end,
    case when d.released_at = now() then 'released' else coalesce(d.released_at::text, '-') end,
    case when d.paid_out_at = now() then 'paid-out' else coalesce(d.paid_out_at::text, '-') end)
  from public.deposits d where d.id = pg_temp.dep(n)
$$;

-- A payout event of subcontractor A1 (or of another account) under a new event id.
create function pg_temp.payout_event(
  type text,
  payout text,
  account text default 'acct_fixtureA'
) returns text language sql as $$
  select pg_temp.apply(pg_temp.new_event(), type, account,
    jsonb_build_object('id', payout, 'amount', 13500, 'currency', 'eur'))
$$;

create temp table early as select pg_temp.make('paid', 'a', false) as n;
select is(pg_temp.payout_event('payout.paid', 'po_fixtureEarly'), 'ignored',
  'a payout is reported paid before its id is stored: no deposit has it yet');
select results_eq(
  $$ select outcome, account from public.stripe_events where object_id = 'po_fixtureEarly' $$,
  $$ values ('ignored', 'acct_fixtureA') $$, 'the event is kept with the payout id');
select is(pg_temp.payout_state((select n from early)), 'paid - - - -',
  'the deposit is still held');
select is_empty(
  $$ select 1 from public.demo_runs where skill = 'stripe-connect-payouts' $$,
  'and there is no run');
select is(pg_temp.call('a_manager', pg_temp.release((select n from early), 'po_fixtureEarly')),
  'true', 'the release then stores the id');
select is(pg_temp.payout_state((select n from early)),
  'paid_out po_fixtureEarly by-manager released paid-out',
  'and the deposit goes straight to paid out');
select results_eq(
  $$ select skill, input, output, result from public.demo_runs
     where skill = 'stripe-connect-payouts' $$,
  $$ values ('stripe-connect-payouts', 'payout.paid, 135.00 EUR',
    'payout sent to the subcontractor', 'ok') $$,
  'with the run of the payout');
select is(pg_temp.payout_event('payout.paid', 'po_fixtureEarly'), 'out_of_order',
  'a later event for that payout changes nothing');

delete from public.demo_runs;
create temp table failed_first as select pg_temp.make('paid', 'a', false) as n;
select is(pg_temp.payout_event('payout.failed', 'po_fixtureDead'), 'ignored',
  'a payout is reported failed before its id is stored');
select is(pg_temp.call('a_manager',
    pg_temp.release((select n from failed_first), 'po_fixtureDead')), 'false',
  'the release of that payout gives false');
select is(pg_temp.payout_state((select n from failed_first)), 'paid - - - -',
  'the deposit stays held, without the payout');
select is_empty(
  $$ select 1 from public.demo_runs where skill = 'stripe-connect-payouts' $$,
  'and there is no run');
select is(pg_temp.call('a_manager',
    pg_temp.release((select n from failed_first), 'po_fixtureSecond')), 'true',
  'it can be released with another payout');
select is(pg_temp.payout_state((select n from failed_first)),
  'released po_fixtureSecond by-manager released -', 'which is released as usual');
select is(pg_temp.payout_event('payout.paid', 'po_fixtureSecond'), 'applied',
  'and paid out by its event');

-- Both events were early: the failure is the later news, whatever order they came in.
select is(pg_temp.payout_event(v.first, v.payout), 'ignored', v.what || ': the first event')
from (values ('payout.paid', 'po_fixtureBoth1', 'paid then failed'),
  ('payout.failed', 'po_fixtureBoth2', 'failed then paid')) v(first, payout, what);
select is(pg_temp.payout_event(v.second, v.payout), 'ignored', v.what || ': the second event')
from (values ('payout.failed', 'po_fixtureBoth1', 'paid then failed'),
  ('payout.paid', 'po_fixtureBoth2', 'failed then paid')) v(second, payout, what);
create temp table both_early as
select v.what, v.payout, pg_temp.make('paid', 'a', false) as n
from (values ('paid then failed', 'po_fixtureBoth1'), ('failed then paid', 'po_fixtureBoth2'))
  v(what, payout);
select is(pg_temp.call('a_manager', pg_temp.release(n, payout)), 'false',
  what || ': the release gives false') from both_early order by n;
select is(pg_temp.payout_state(n), 'paid - - - -', what || ': the deposit stays held')
from both_early order by n;

-- What does not count: another account, and another type of event.
select is(pg_temp.payout_event('payout.paid', 'po_fixtureOthers', 'acct_fixtureB'), 'ignored',
  'another account reports a payout under an id not yet stored');
select is(pg_temp.payout_event(t, 'po_fixtureUnrelated'), 'ignored', 'an event ' || t)
from unnest(array['payout.created', 'payout.updated']) t;
create temp table unmoved as
select v.what, v.payout, pg_temp.make('paid', 'a', false) as n
from (values ('an event of another account', 'po_fixtureOthers'),
  ('an event of another type', 'po_fixtureUnrelated')) v(what, payout);
select is(pg_temp.call('a_manager', pg_temp.release(n, payout)), 'true',
  what || ' does not stop the release') from unmoved order by n;
select is(pg_temp.payout_state(n), format('released %s by-manager released -', payout),
  what || ' does not pay the deposit out') from unmoved order by n;

-- The early event does not get round the rules of a release.
create temp table not_done as select pg_temp.make('paid', 'a', false) as n;
select pg_temp.set_job((select n from not_done), 'in_progress');
select is(pg_temp.payout_event('payout.paid', 'po_fixtureWaiting'), 'ignored',
  'an early event for a job that is not done');
select is(pg_temp.call('a_manager',
    pg_temp.release((select n from not_done), 'po_fixtureWaiting')), '23514 job is not done',
  'the release is still refused');
select is(pg_temp.payout_state((select n from not_done)), 'paid - - - -', 'and nothing moved');

-- ---------------------------------------------------------------------------------------------
-- A payout that the bank returns after it was reported paid
-- ---------------------------------------------------------------------------------------------

delete from public.deposits;
create temp table returned as select pg_temp.make('paid', 'a', false) as n;
select is(pg_temp.call('a_manager', pg_temp.release((select n from returned), 'po_fixtureBack')),
  'true', 'a deposit is released');
select is(pg_temp.payout_event('payout.paid', 'po_fixtureBack'), 'applied', 'and paid out');
select is(pg_temp.payout_event('payout.failed', 'po_fixtureBack', 'acct_fixtureB'), 'mismatch',
  'a return reported by another account is a mismatch');
select is(pg_temp.status((select n from returned)), 'paid_out', 'and changes nothing');
delete from public.demo_runs;
select is(pg_temp.payout_event('payout.failed', 'po_fixtureBack'), 'applied',
  'the bank returns the payout');
select is(pg_temp.payout_state((select n from returned)), 'paid - - - -',
  'the deposit is held again, with release and payout cleared');
select results_eq(
  $$ select paid_at is null, returned_at = now() from public.deposits
     where id = pg_temp.dep((select n from returned)) $$,
  $$ values (true, true) $$, 'and the time of the return is kept');
select results_eq(
  $$ select input, output, result from public.demo_runs
     where skill = 'stripe-connect-payouts' $$,
  $$ values ('payout.failed, 135.00 EUR', 'payout returned; deposit held again', 'ok') $$,
  'the return is one run');
select is(pg_temp.call('a_manager', pg_temp.request(
    (select job_id from public.deposits where id = pg_temp.dep((select n from returned))))),
  '23505 job already has an active deposit',
  'its job takes no new deposit while the money is held');
select is(pg_temp.call('a_manager', pg_temp.release((select n from returned), 'po_fixtureBack')),
  'false', 'the returned payout cannot release it again');
select is(pg_temp.call('a_manager',
    pg_temp.release((select n from returned), 'po_fixtureRetry')), 'true',
  'a new payout can');
select is(pg_temp.payout_event('payout.paid', 'po_fixtureRetry'), 'applied', 'and pays it out');
select matches(pg_temp.call('a_manager', pg_temp.request(
    (select job_id from public.deposits where id = pg_temp.dep((select n from returned))))),
  '^[0-9a-f-]{36}$', 'once paid out, the job takes a new deposit');

-- The job may have taken another deposit before the bank returned the first one.
select is(pg_temp.payout_event('payout.failed', 'po_fixtureRetry'), 'applied',
  'a return applies although the job has a newer active deposit');
select results_eq(
  $$ select status::text from public.deposits
     where job_id = (select job_id from public.deposits
                     where id = pg_temp.dep((select n from returned)))
     order by 1 $$,
  $$ values ('paid'), ('pending') $$, 'the returned one is held next to the new one');
select is(pg_temp.call('a_manager',
    pg_temp.release((select n from returned), 'po_fixtureThird')), 'true',
  'and can still be released');

-- ---------------------------------------------------------------------------------------------
-- The run log: stripe-connect-payouts
-- ---------------------------------------------------------------------------------------------

delete from public.demo_runs;
delete from public.stripe_events;
create temp table logged as
select pg_temp.make('pending', 'a', true, tests.inquiry('a1')) as first,
  pg_temp.make('pending') as expires, pg_temp.make('pending') as fails,
  pg_temp.make('released') as fails_payout;

create temp table story (step int, type text, account text, object jsonb, expected text);
insert into story
select v.* from logged l, lateral (values
  (1, 'checkout.session.completed', null, pg_temp.session(l.first, '{"amount_total": 1}'),
   'mismatch'),
  (2, 'checkout.session.completed', null,
   pg_temp.session(l.first, '{"payment_status": "unpaid"}'), 'ignored'),
  (3, 'checkout.session.completed', null, pg_temp.session(l.first), 'applied'),
  (4, 'checkout.session.expired', null, pg_temp.session(l.first), 'out_of_order'),
  (5, 'checkout.session.expired', null, pg_temp.session(l.expires), 'applied'),
  (6, 'checkout.session.async_payment_failed', null, pg_temp.session(l.fails), 'applied'),
  (7, 'payout.failed', 'acct_fixtureA', pg_temp.payout(l.fails_payout), 'applied'),
  (8, 'charge.refunded', null, pg_temp.session(l.first), 'ignored')
) v(step, type, account, object, expected);

select is(pg_temp.apply('evt_fixture_story' || step, type, account, object), expected,
  'step ' || step || ' of the story is ' || expected)
from (select * from story order by step) s;
-- The payout of the first one, once released.
select is(pg_temp.call('a_manager',
    pg_temp.release((select first from logged), 'po_fixtureStory')), 'true',
  'the first deposit of the story is released');
select is(pg_temp.apply('evt_fixture_story9', 'payout.paid', 'acct_fixtureA',
    pg_temp.payout((select first from logged), '{"id": "po_fixtureStory"}')), 'applied',
  'and the payout arrives');
select is(pg_temp.apply('evt_fixture_story10', 'payout.failed', 'acct_fixtureA',
    pg_temp.payout((select first from logged), '{"id": "po_fixtureStory"}')), 'applied',
  'and is returned');

select results_eq(
  $$ select input, output, result from public.demo_runs
     where skill = 'stripe-connect-payouts' order by id $$,
  $$ values
    ('checkout.session.completed, 150.00 EUR', 'refused: amount or account does not match',
     'error'),
    ('checkout.session.completed, 150.00 EUR', 'deposit marked paid; payout held', 'ok'),
    ('checkout.session.expired, 150.00 EUR', 'ignored: event out of order', 'ok'),
    ('checkout.session.expired, 150.00 EUR', 'checkout expired; deposit closed', 'ok'),
    ('checkout.session.async_payment_failed, 150.00 EUR', 'payment failed; deposit closed',
     'ok'),
    ('payout.failed, 135.00 EUR', 'payout failed; deposit held again', 'ok'),
    ('payout.paid, 135.00 EUR', 'payout sent to the subcontractor', 'ok'),
    ('payout.failed, 135.00 EUR', 'payout returned; deposit held again', 'ok') $$,
  'applied, refused and late events are one run each, with type and amount only');
select is_empty(
  $$ select 1 from public.demo_runs
     where skill = 'stripe-connect-payouts'
       and input || ' ' || output
         ~ '(evt|cs|pi|po|acct)_|[0-9a-f]{8}-[0-9a-f]{4}|@|Robin|Sample|R\*|Alder|Secret' $$,
  'no run carries an id, a name or an email address');
select ok(
  (select bool_and(duration_ms between 0 and 60000) from public.demo_runs
   where skill = 'stripe-connect-payouts'), 'each with the time it took');

-- ---------------------------------------------------------------------------------------------
-- What never changes
-- ---------------------------------------------------------------------------------------------

create temp table fixed as select pg_temp.make('pending') as n;
select throws_ok(
  format('update public.deposits set %I = %L where id = %L', v.col, v.value,
    pg_temp.dep((select n from fixed))),
  '23514', 'the terms of a deposit cannot be changed',
  'not even the owner changes ' || v.col || ' of a deposit')
from (values
  ('id', gen_random_uuid()::text),
  ('company_id', tests.company('b')::text),
  ('job_id', tests.job('a_open')::text),
  ('subcontractor_id', pg_temp.sub('a2')::text),
  ('amount_minor', '500'),
  ('fee_minor', '0'),
  ('currency', 'usd'),
  ('requested_by', tests.uid('a_admin')::text),
  ('created_at', '2000-01-01')
) v(col, value);
update public.deposits set status = 'expired' where id = pg_temp.dep((select n from fixed));
select is(pg_temp.status((select n from fixed)), 'expired', 'the status does change');
select is(
  (select updated_at from public.deposits where id = pg_temp.dep((select n from fixed))),
  now(), 'and updated_at is maintained');

-- ---------------------------------------------------------------------------------------------
-- Delivery of the outbound events
-- ---------------------------------------------------------------------------------------------

delete from public.outbound_events;

create function pg_temp.outbound(n int) returns uuid language sql as $$
  select ('eeeeeeee-8888-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

-- Events 1 to 60 wait, 1 the oldest. Older still: one delivered, one failed, one used up.
insert into public.outbound_events (id, company_id, type, payload, created_at)
select pg_temp.outbound(n), tests.company('a'), 'deposit.paid', '{}',
  now() - (100 - n) * interval '1 minute'
from generate_series(1, 60) n;
insert into public.outbound_events
  (id, company_id, type, payload, status, attempts, created_at)
select pg_temp.outbound(v.n), tests.company('a'), 'deposit.paid', '{}', v.status, v.attempts,
  now() - interval '1 day'
from (values (901, 'delivered', 1), (902, 'failed', 5), (903, 'pending', 5))
  v(n, status, attempts);

-- The numbers of the events a claim returns to the server, in its order.
create function pg_temp.claimed(args text default '') returns text language plpgsql as $$
declare
  result text;
begin
  set local role service_role;
  execute format(
    'select coalesce(string_agg(right(id::text, 3)::int::text, '',''), '''')
     from public.claim_outbound_events(%s)', args) into result;
  reset role;
  return result;
end $$;

create function pg_temp.numbers(first int, last int) returns text language sql as $$
  select string_agg(n::text, ',' order by n) from generate_series(first, last) n
$$;

create function pg_temp.server_value(statement text) returns text language plpgsql as $$
declare
  result text;
begin
  set local role service_role;
  begin
    execute statement into result;
  exception when others then
    result := sqlstate;
  end;
  reset role;
  return result;
end $$;

create function pg_temp.finish(n int, delivered boolean, error text default null)
returns text language sql as $$
  select pg_temp.server_value(format('select public.finish_outbound_event(%L, %L, %L)',
    pg_temp.outbound(n), delivered, error))
$$;

create function pg_temp.event_state(n int) returns text language sql as $$
  select concat_ws(' ', status, attempts,
    case when delivered_at = now() then 'now' else coalesce(delivered_at::text, '-') end,
    coalesce(char_length(last_error)::text, '-'))
  from public.outbound_events where id = pg_temp.outbound(n)
$$;

select is(pg_temp.call(w, 'select count(*) from public.claim_outbound_events()'),
  '42501 permission denied for function claim_outbound_events',
  tests.who(w) || ' cannot claim an outbound event')
from (select 'anon' union all select tests.signed_in()) who(w);
select is(pg_temp.call(w, format('select public.finish_outbound_event(%L, true)',
    pg_temp.outbound(1))),
  '42501 permission denied for function finish_outbound_event',
  tests.who(w) || ' cannot finish an outbound event')
from (select 'anon' union all select tests.signed_in()) who(w);
select is(
  (select coalesce(sum(attempts), 0)::int from public.outbound_events
   where created_at > now() - interval '2 hours'), 0, 'none of that counted an attempt');

select is(pg_temp.claimed('3'), '1,2,3', 'the server claims the oldest waiting events');
select is(pg_temp.event_state(n), 'pending 1 - -', 'event ' || n || ' counts an attempt')
from generate_series(1, 3) n;
select is(pg_temp.event_state(4), 'pending 0 - -', 'the next one is left as it was');
select is(pg_temp.claimed(), pg_temp.numbers(1, 10), 'ten by default');
select is(pg_temp.claimed('null'), pg_temp.numbers(1, 10), 'ten for null');
select is(pg_temp.claimed(v.asked), '1', 'one when asked for ' || v.asked)
from (values ('0'), ('-5')) v(asked);
select is(pg_temp.claimed('1000'), pg_temp.numbers(2, 51),
  'and fifty at most, without those that have had five attempts');
select is(pg_temp.event_state(1), 'pending 5 - -', 'event 1 has had its five');
select results_eq(
  'select id, attempts from public.outbound_events where created_at = now() - interval ''1 day''
   order by id',
  $$ values (pg_temp.outbound(901), 1), (pg_temp.outbound(902), 5),
       (pg_temp.outbound(903), 5) $$,
  'a delivered, a failed and a used up event are never claimed');

-- Finishing
select is(pg_temp.finish(6, true, 'ignored'), 'true', 'a delivery is finished');
select is(pg_temp.event_state(6), format('delivered %s now -',
    (select attempts from public.outbound_events where id = pg_temp.outbound(6))),
  'the event is delivered, with the time and no error');
select is(pg_temp.finish(6, d), 'false', 'a delivered event is not finished again')
from unnest(array[true, false]) d;
select is(pg_temp.finish(51, false, repeat('x', 500)), 'true', 'a failed attempt is finished');
select is(pg_temp.event_state(51), 'pending 1 - 300',
  'the event waits, with the error cut at 300 characters');
select is(pg_temp.finish(51, false), 'true', 'a failed attempt without an error');
select is(pg_temp.event_state(51), 'pending 1 - -', 'clears the last one');
select is(pg_temp.finish(902, true), 'false', 'a failed event is not finished');
select is(pg_temp.finish(999, true), 'false', 'an unknown event gives false');

-- Five failed attempts
delete from public.outbound_events;
insert into public.outbound_events (id, company_id, type, payload)
values (pg_temp.outbound(1), tests.company('a'), 'deposit.paid', '{}');
create function pg_temp.attempt_and_fail() returns text language plpgsql as $$
declare
  claimed text := pg_temp.claimed('1');
  finished text;
begin
  finished := pg_temp.finish(1, false, 'connection refused');
  return concat_ws(' ', claimed, finished, pg_temp.event_state(1));
end $$;
select is(pg_temp.attempt_and_fail(),
  format('1 true %s %s - 18', case when n < 5 then 'pending' else 'failed' end, n),
  'failed attempt ' || n)
from generate_series(1, 5) n;
select is(pg_temp.claimed(), '', 'a failed event is not claimed again');

-- ---------------------------------------------------------------------------------------------
-- A job with a deposit stays
-- ---------------------------------------------------------------------------------------------

create function pg_temp.delete_job(job uuid) returns text language sql as $$
  select format('delete from public.jobs where id = %L returning id', job)
$$;

-- So that deleting a job cannot take its requests out of the count of the day.
delete from public.deposits;
select is(pg_temp.request_and_expire(20), 20, 'a company uses up its requests on one job');
select is(pg_temp.call('a_manager', pg_temp.delete_job(tests.job('a_open'))),
  '23503 job has a deposit', 'and cannot delete that job');
select is(pg_temp.call('a_manager', pg_temp.request(tests.job('a_tech1'))),
  'P0003 daily deposit limit reached', 'so the count stays');

delete from public.deposits;
create temp table kept as
select s::text as status, pg_temp.make(s::text) as n
from unnest(enum_range(null::public.deposit_status)) s;
alter table kept add column job uuid;
update kept set job = (select job_id from public.deposits where id = pg_temp.dep(kept.n));

select is(pg_temp.call(w, pg_temp.delete_job(job)), '23503 job has a deposit',
  tests.who(w) || ' cannot delete a job whose deposit is ' || status)
from kept, unnest(array['a_admin', 'a_manager']) w;
select is(pg_temp.as_server(pg_temp.delete_job(job)), '23503',
  'nor can the service role, with the deposit ' || status)
from kept;
select throws_ok(pg_temp.delete_job(job), '23503', 'job has a deposit',
  'nor the owner, with the deposit ' || status)
from kept;
select is(pg_temp.call('a_dispatcher', pg_temp.delete_job(job)), 'null',
  'a dispatcher deletes none, as before')
from kept where status = 'paid';
select is((select count(*)::int from public.deposits), 6, 'every deposit is still there');

insert into public.jobs (id, company_id, title, service_type, address)
values ('ffffffff-2222-4000-8000-000000000009', tests.company('a'), 'No deposit', 'other',
  'Somewhere');
select is(pg_temp.call('a_manager',
    pg_temp.delete_job('ffffffff-2222-4000-8000-000000000009')),
  'ffffffff-2222-4000-8000-000000000009', 'a job without a deposit is deleted as before');

select throws_ok(
  format('delete from public.subcontractors where id = %L', pg_temp.sub('a1')),
  '23503', null, 'a subcontractor with deposits cannot be deleted either');

insert into public.outbound_events (company_id, type, payload)
values (tests.company('a'), 'deposit.paid', '{}');
select lives_ok(
  format('delete from public.companies where id = %L', tests.company('a')),
  'deleting the company takes all of it');
select is(
  (select count(*)::int from public.deposits)
    + (select count(*)::int from public.subcontractors where company_id = tests.company('a'))
    + (select count(*)::int from public.outbound_events where company_id = tests.company('a')),
  0, 'deposits, subcontractors and outbound events included');

-- ---------------------------------------------------------------------------------------------
-- set_subcontractor_account
-- ---------------------------------------------------------------------------------------------

create function pg_temp.set_account(sub text, account text) returns text language sql as $$
  select format('select public.set_subcontractor_account(%L, %L)', pg_temp.sub(sub), account)
$$;

select is(pg_temp.call(w, pg_temp.set_account('b2', 'acct_taken')),
  '42501 permission denied for function set_subcontractor_account',
  tests.who(w) || ' cannot set an account')
from unnest(array['anon', 'outsider', 'b_admin', 'b_manager']) w;
select is(pg_temp.server_value(pg_temp.set_account('b2', v.account)), '23514',
  v.what || ' is refused as an account id')
from (values ('another kind of id', 'cus_abc'), ('an id with a dash', 'acct_a-b'),
  ('an empty id', ''), ('no id', null)) v(what, account);
select is(pg_temp.server_value(pg_temp.set_account('b2', 'acct_fixtureB')), '23505',
  'the account of another subcontractor is refused');
select is(pg_temp.server_value(pg_temp.set_account('b2', 'acct_fixtureB2')), 'true',
  'the service role stores a connected account');
select is(
  (select stripe_account_id from public.subcontractors where id = pg_temp.sub('b2')),
  'acct_fixtureB2', 'on that subcontractor');
select is(pg_temp.server_value(pg_temp.set_account('b9', 'acct_fixtureB9')), 'false',
  'an unknown subcontractor gives false');

select * from finish();
rollback;
