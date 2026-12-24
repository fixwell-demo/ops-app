-- Deposits: who reads them, how the office requests, expires and releases one, how a verified
-- Stripe event is bound to a deposit and what it does in every status, the deposit.paid event it
-- emits, what can never change afterwards, the job that a deposit keeps, how the server leases
-- and finishes the outbound events, and the connected accounts that a reset keeps. Also what
-- becomes of a payment that arrives after its request was closed, and of a job whose deposit was
-- refunded.
begin;
select plan(1312);
select tests.create_fixture();

-- Only this test's runs, so that each one can be told. All of it is rolled back.
delete from public.demo_runs;
-- A used local database may hold the accounts of the setup script.
delete from private.connected_accounts;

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

-- Deposit number n.
create function pg_temp.dep(n bigint) returns uuid language sql as $$
  select ('dddddddd-7777-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

create function pg_temp.new_event() returns text language sql as $$
  select 'evt_fixture_' || nextval('pg_temp.event_n')
$$;

-- A deposit of 150.00 on a finished job of its own, written by the owner in any status; returns
-- n. It has a session and a PaymentIntent whatever the status, so that the status alone decides
-- what an event does to it.
create function pg_temp.make(
  p_status text default 'pending',
  p_co text default 'a',
  p_age interval default '0',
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
    fee_minor, currency, stripe_account_id, status, stripe_checkout_session_id,
    stripe_payment_intent_id, stripe_payout_id, requested_by, created_at, updated_at)
  -- updated_at starts in the past so that the maintenance trigger is observable.
  values (pg_temp.dep(n), tests.company(p_co), job, pg_temp.sub(p_co || '1'), 15000, 1500,
    'eur', 'acct_fixture' || upper(p_co), p_status::public.deposit_status,
    'cs_test_fixture' || n, 'pi_fixture' || n,
    case when p_status = 'paid_out' then 'po_fixture' || n end,
    tests.uid(p_co || '_manager'), now() - p_age, '2000-01-01');
  return n;
end $$;

create function pg_temp.status(n bigint) returns text language sql as $$
  select status::text from public.deposits where id = pg_temp.dep(n)
$$;

create function pg_temp.row_of(n bigint) returns jsonb language sql as $$
  select to_jsonb(d) from public.deposits d where d.id = pg_temp.dep(n)
$$;

-- Where the row is: it moves with every write, while now() stands still in a test.
create function pg_temp.version(n bigint) returns text language sql as $$
  select ctid::text from public.deposits where id = pg_temp.dep(n)
$$;

-- The objects of Stripe's events for deposit n, as the server's calls would have stamped them.
create function pg_temp.session(n bigint, overrides jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object('id', 'cs_test_fixture' || n, 'object', 'checkout.session',
    'payment_status', 'paid', 'amount_total', 15000, 'currency', 'eur',
    'payment_intent', 'pi_fixture' || n, 'client_reference_id', pg_temp.dep(n),
    'metadata', jsonb_build_object('deposit_id', pg_temp.dep(n))) || overrides
$$;

create function pg_temp.stamp(n bigint, epoch text default null) returns jsonb
language sql as $$
  select jsonb_build_object('deposit_id', pg_temp.dep(n), 'payout_epoch',
    coalesce(epoch,
      (select d.payout_epoch::text from public.deposits d where d.id = pg_temp.dep(n)), '1'))
$$;

create function pg_temp.payout(n bigint, overrides jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object('id', 'po_fixture' || n, 'object', 'payout', 'amount', 13500,
    'currency', 'eur', 'metadata', pg_temp.stamp(n)) || overrides
$$;

create function pg_temp.charge(n bigint, overrides jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object('id', 'ch_fixture' || n, 'object', 'charge', 'amount', 15000,
    'amount_refunded', 15000, 'refunded', true, 'currency', 'eur',
    'payment_intent', 'pi_fixture' || n) || overrides
$$;

-- The webhook's call: the outcome, or '<sqlstate> <message>'.
create function pg_temp.apply(
  event_id text,
  type text,
  account text,
  object jsonb,
  livemode boolean default false
) returns text language plpgsql as $$
declare
  result text;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  begin
    result := public.apply_stripe_event(event_id, type, account, livemode, object);
  exception when others then
    result := sqlstate || ' ' || sqlerrm;
  end;
  -- Not tests.logout(): the service role has no right to use that schema.
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return result;
end $$;

-- A payout event of deposit n from its own account, under a new event id.
create function pg_temp.payout_event(type text, n bigint, overrides jsonb default '{}')
returns text language sql as $$
  select pg_temp.apply(pg_temp.new_event(), type,
    (select d.stripe_account_id from public.deposits d where d.id = pg_temp.dep(n)),
    pg_temp.payout(n, overrides))
$$;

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

-- What `statement` returns to the service role, or '<sqlstate>'.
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

create function pg_temp.request(job uuid, sub text default 'a1', amount text default '15000')
returns text language sql as $$
  select format('select public.request_deposit(%L, %L, %L)', job, pg_temp.sub(sub), amount)
$$;

create function pg_temp.expire(n bigint) returns text language sql as $$
  select format('select public.expire_deposit(%L)', pg_temp.dep(n))
$$;

create function pg_temp.release(n bigint) returns text language sql as $$
  select format('select public.release_deposit(%L)', pg_temp.dep(n))
$$;

create function pg_temp.job_of(n bigint) returns uuid language sql as $$
  select job_id from public.deposits where id = pg_temp.dep(n)
$$;

create function pg_temp.set_job(n bigint, p_status text) returns void language sql as $$
  update public.jobs set status = p_status::public.job_status where id = pg_temp.job_of(n)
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
select has_table('private'::name, 'connected_accounts'::name,
  'table private.connected_accounts exists');
select ok(
  (select relrowsecurity from pg_class where oid = 'private.connected_accounts'::regclass),
  'with row-level security');
select enum_has_labels('public'::name, 'deposit_status'::name,
  array['pending', 'paid', 'released', 'paid_out', 'expired', 'failed', 'refunded', 'paid_late'],
  'a deposit has one of eight statuses');
select has_index('public'::name, t::name, i::name, 'table ' || t || ' has the index ' || i)
from (values
  ('deposits', 'deposits_one_active_per_job_idx'),
  ('deposits', 'deposits_company_id_job_id_idx'),
  ('deposits', 'deposits_company_id_subcontractor_id_idx'),
  ('deposits', 'deposits_company_id_created_at_idx'),
  ('deposits', 'deposits_stripe_payment_intent_id_key'),
  ('stripe_events', 'stripe_events_refunded_payment_intent_id_idx'),
  ('outbound_events', 'outbound_events_company_id_created_at_idx'),
  ('outbound_events', 'outbound_events_pending_idx')
) v(t, i);
select col_type_is('public'::name, t::name, c::name, type, t || '.' || c || ' is ' || type)
from (values
  ('deposits', 'stripe_account_id', 'text'),
  ('deposits', 'payout_epoch', 'integer'),
  ('deposits', 'returned_at', 'timestamp with time zone'),
  ('deposits', 'refunded_at', 'timestamp with time zone'),
  ('stripe_events', 'object_id', 'text'),
  ('stripe_events', 'amount', 'bigint'),
  ('stripe_events', 'currency', 'text'),
  ('stripe_events', 'deposit_id', 'uuid'),
  ('stripe_events', 'refunded_payment_intent_id', 'text'),
  ('outbound_events', 'claimed_at', 'timestamp with time zone')
) v(t, c, type);
select col_not_null('public'::name, 'deposits'::name, c::name, 'deposits.' || c || ' is set')
from unnest(array['stripe_account_id', 'payout_epoch']) c;
select col_default_is('public'::name, 'deposits'::name, 'payout_epoch'::name, '1',
  'the first payout epoch is 1');
select matches(obj_description('public.outbound_events'::regclass), 'deduplicate on id',
  'the outbound events say that receivers deduplicate on id');

-- The table refuses what the functions would never write.
create temp table bad (what text, statement text, code text);
insert into bad
select v.what, format(
    'insert into public.deposits (company_id, job_id, subcontractor_id, amount_minor,
       fee_minor, currency, stripe_account_id, payout_epoch, stripe_checkout_session_id,
       requested_by)
     values (%L, %L, %L, %s, %s, %L, %L, %s, %L, %L)',
    tests.company('a'), tests.job(v.job), pg_temp.sub(v.sub), v.amount, v.fee, v.currency,
    v.account, v.epoch, v.session, tests.uid('a_manager')), v.code
from (values
  ('an amount under 5.00', 'a_open', 'a1', 499, 49, 'eur', 'acct_x', 1, null::text, '23514'),
  ('an amount over 500.00', 'a_open', 'a1', 50001, 5000, 'eur', 'acct_x', 1, null, '23514'),
  ('a negative fee', 'a_open', 'a1', 500, -1, 'eur', 'acct_x', 1, null, '23514'),
  ('a fee of the whole amount', 'a_open', 'a1', 500, 500, 'eur', 'acct_x', 1, null, '23514'),
  ('a currency other than eur', 'a_open', 'a1', 500, 50, 'usd', 'acct_x', 1, null, '23514'),
  ('a currency in capitals', 'a_open', 'a1', 500, 50, 'EUR', 'acct_x', 1, null, '23514'),
  ('no connected account', 'a_open', 'a1', 500, 50, 'eur', null, 1, null, '23502'),
  ('an account that is no account id', 'a_open', 'a1', 500, 50, 'eur', 'cus_x', 1, null,
   '23514'),
  ('a payout epoch of zero', 'a_open', 'a1', 500, 50, 'eur', 'acct_x', 0, null, '23514'),
  ('a live mode session id', 'a_open', 'a1', 500, 50, 'eur', 'acct_x', 1, 'cs_live_abc',
   '23514'),
  ('a job of another company', 'b_open', 'a1', 500, 50, 'eur', 'acct_x', 1, null, '23503'),
  ('a subcontractor of another company', 'a_open', 'b1', 500, 50, 'eur', 'acct_x', 1, null,
   '23503')
) v(what, job, sub, amount, fee, currency, account, epoch, session, code);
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
            fee_minor, currency, stripe_account_id, status, requested_by)
          select company_id, job_id, subcontractor_id, amount_minor, fee_minor, currency,
            stripe_account_id, %L, requested_by
          from public.deposits where id = %L', s, pg_temp.dep((select n from two))),
  '23505', null, 'a job with an active deposit takes no second one that is ' || s)
from unnest(array['pending', 'paid', 'released']) s;

-- ---------------------------------------------------------------------------------------------
-- The functions
-- ---------------------------------------------------------------------------------------------

create temp table fn (signature text, returns text, caller text);
insert into fn values
  ('public.request_deposit(uuid,uuid,integer)', 'uuid', 'authenticated'),
  ('public.expire_deposit(uuid)', 'boolean', 'authenticated'),
  ('public.release_deposit(uuid)', 'integer', 'authenticated'),
  ('public.apply_stripe_event(text,text,text,boolean,jsonb)', 'text', 'service_role'),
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
select hasnt_function('public'::name, 'attach_checkout_session'::name,
  'there is no function that takes a session id from a caller');
select is(to_regprocedure(s)::text, null, s || ' does not exist')
from unnest(array['public.request_deposit(uuid,uuid,integer,text)',
  'public.release_deposit(uuid,text)', 'public.apply_stripe_event(text,text,text,jsonb)']) s;
select is_empty(
  $$ select p.oid::regprocedure::text from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname ~ 'deposit|subcontractor|stripe'
       and has_function_privilege('authenticated', p.oid, 'execute')
       and p.proargtypes::oid[] && array['text', 'varchar', 'json', 'jsonb']::regtype[]::oid[] $$,
  'no deposit function of a signed-in user takes text: there is nowhere to put a Stripe id');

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
  tests.read_as(w, 'select subcontractor_id from private.connected_accounts'), 'error 42501',
  tests.who(w) || ' cannot read the connected accounts')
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
select table_privs_are('private', 'connected_accounts', r, array[]::text[],
  'the ' || r || ' role holds nothing on connected_accounts')
from unnest(array['anon', 'authenticated', 'service_role']) r;
select table_privs_are('public', t, 'anon', array[]::text[],
  'the anon role holds nothing on ' || t)
from unnest(array['subcontractors', 'deposits', 'outbound_events']) t;
select ok(not has_any_column_privilege(r, t, 'insert, update'),
  'the ' || r || ' role cannot write even a single column of ' || t)
from unnest(array['anon', 'authenticated', 'service_role']) r,
     unnest(array['public.subcontractors', 'public.deposits', 'public.stripe_events',
       'public.outbound_events', 'private.connected_accounts']) t;

-- Behaviour, not only grants: every direct write fails and changes nothing. Each column that
-- holds a Stripe id has a probe of its own.
create temp table write_probe (target text, verb text, statement text not null);
insert into write_probe values
  ('public.subcontractors', 'insert into', format(
    'insert into public.subcontractors (company_id, name, service_type)
     values (%L, ''X'', ''other'')', tests.company('a'))),
  ('public.subcontractors', 'update the account of',
    $$ update public.subcontractors set stripe_account_id = 'acct_taken' $$),
  ('public.subcontractors', 'delete from', 'delete from public.subcontractors'),
  ('public.deposits', 'insert into', format(
    'insert into public.deposits (company_id, job_id, subcontractor_id, amount_minor,
       fee_minor, currency, stripe_account_id, stripe_checkout_session_id, requested_by)
     values (%L, %L, %L, 500, 50, ''eur'', ''acct_taken'', ''cs_test_taken'', %L)',
    tests.company('a'), tests.job('a_open'), pg_temp.sub('a1'), tests.uid('a_manager'))),
  ('public.deposits', 'update the status of',
    $$ update public.deposits set status = 'paid_out' $$),
  ('public.deposits', 'update the session id of',
    $$ update public.deposits set stripe_checkout_session_id = 'cs_test_taken' $$),
  ('public.deposits', 'update the payment intent of',
    $$ update public.deposits set stripe_payment_intent_id = 'pi_taken' $$),
  ('public.deposits', 'update the payout id of',
    $$ update public.deposits set stripe_payout_id = 'po_taken' $$),
  ('public.deposits', 'update the account of',
    $$ update public.deposits set stripe_account_id = 'acct_taken' $$),
  ('public.deposits', 'delete from', 'delete from public.deposits'),
  ('public.stripe_events', 'insert into',
    $$ insert into public.stripe_events (id, type, outcome)
       values ('evt_forged', 'payout.paid', 'applied') $$),
  ('public.stripe_events', 'update', $$ update public.stripe_events set outcome = 'applied' $$),
  ('public.stripe_events', 'delete from', 'delete from public.stripe_events'),
  ('public.outbound_events', 'insert into', format(
    'insert into public.outbound_events (company_id, type, payload)
     values (%L, ''deposit.paid'', ''{}'')', tests.company('a'))),
  ('public.outbound_events', 'update',
    $$ update public.outbound_events set status = 'delivered' $$),
  ('public.outbound_events', 'delete from', 'delete from public.outbound_events'),
  ('private.connected_accounts', 'insert into', format(
    'insert into private.connected_accounts values (%L, ''acct_taken'')', pg_temp.sub('a2'))),
  ('private.connected_accounts', 'update',
    $$ update private.connected_accounts set stripe_account_id = 'acct_taken' $$),
  ('private.connected_accounts', 'delete from', 'delete from private.connected_accounts');

select is(
  tests.attempt(w, p.statement, p.target::regclass), '42501 unchanged',
  tests.who(w) || ' cannot ' || p.verb || ' ' || p.target || ' directly')
from (select 'anon' union all select tests.signed_in()) who(w), write_probe p;
select is(pg_temp.as_server(statement), '42501',
  'the service role cannot ' || verb || ' ' || target || ' directly')
from write_probe;

-- Nor through the two functions that write Stripe ids.
select is(pg_temp.call(w, format(
    'select public.apply_stripe_event(%L, %L, null, false, %L)', 'evt_forged',
    'checkout.session.completed', '{}')),
  '42501 permission denied for function apply_stripe_event',
  tests.who(w) || ' cannot execute apply_stripe_event')
from (select 'anon' union all select tests.signed_in()) who(w);
select is(pg_temp.call(w, format('select public.set_subcontractor_account(%L, %L)',
    pg_temp.sub('b2'), 'acct_taken')),
  '42501 permission denied for function set_subcontractor_account',
  tests.who(w) || ' cannot set an account')
from (select 'anon' union all select tests.signed_in()) who(w);

-- ---------------------------------------------------------------------------------------------
-- The office functions, for every role of both companies, the outsider and anonymous visitors
-- ---------------------------------------------------------------------------------------------

delete from public.deposits;
delete from public.outbound_events;
delete from public.stripe_events;

-- Per company: two deposits old enough to expire and two that are held.
create temp table office as
select co, pg_temp.make('pending', co, '2 days') as old1,
  pg_temp.make('pending', co, '2 days') as old2,
  pg_temp.make('paid', co) as held1, pg_temp.make('paid', co) as held2
from unnest(array['a', 'b']) co;

create temp table office_before as select pg_temp.written() as w;
-- Everybody but the admin and manager of the company, with the answer of each function.
create temp view strangers as
select o.co, w.label, o.old1, o.held1
from office o, (select tests.signed_in()) w(label)
where not (split_part(w.label, '_', 1) = o.co and pg_temp.may_manage(w.label));

select is(pg_temp.call(label, pg_temp.request(tests.job(co || '_open'), co || '1')), 'null',
  tests.who(label) || ' gets null for a deposit request of company ' || upper(co))
from strangers;
select is(pg_temp.call(label, pg_temp.expire(old1)), 'false',
  tests.who(label) || ' cannot expire a deposit of company ' || upper(co))
from strangers;
select is(pg_temp.call(label, pg_temp.release(held1)), 'null',
  tests.who(label) || ' cannot release a deposit of company ' || upper(co))
from strangers;
select is(pg_temp.call('anon', v.statement),
  '42501 permission denied for function ' || v.name,
  'an anonymous visitor cannot execute ' || v.name || ' for company ' || upper(o.co))
from office o, lateral (values
  ('request_deposit', pg_temp.request(tests.job(o.co || '_open'), o.co || '1')),
  ('expire_deposit', pg_temp.expire(o.old1)),
  ('release_deposit', pg_temp.release(o.held1))
) v(name, statement);
select is(pg_temp.written(), (select w from office_before), 'none of that wrote anything');

-- A deposit that does not exist gets the same answers.
select is(pg_temp.call('a_manager', pg_temp.expire(999999)), 'false',
  'an unknown deposit cannot be expired');
select is(pg_temp.call('a_manager', pg_temp.release(999999)), 'null', 'nor released');

select matches(
  pg_temp.call(co || '_manager', pg_temp.request(tests.job(co || '_open'), co || '1')),
  '^[0-9a-f-]{36}$', 'a manager of company ' || upper(co) || ' requests a deposit') from office;
select matches(
  pg_temp.call(co || '_admin', pg_temp.request(tests.job(co || '_tech2'), co || '1')),
  '^[0-9a-f-]{36}$', 'so does an admin of company ' || upper(co)) from office;
select is(pg_temp.call(co || '_manager', pg_temp.expire(old1)), 'true',
  'a manager of company ' || upper(co) || ' expires a deposit') from office;
select is(pg_temp.call(co || '_admin', pg_temp.expire(old2)), 'true',
  'so does an admin of company ' || upper(co)) from office;
select is(pg_temp.call(co || '_manager', pg_temp.release(held1)), '1',
  'a manager of company ' || upper(co) || ' releases a deposit') from office;
select is(pg_temp.call(co || '_admin', pg_temp.release(held2)), '1',
  'so does an admin of company ' || upper(co)) from office;

select is_empty(
  $$ select 1 from public.deposits
     where job_id in (select tests.job(co || j) from office, unnest(array['_open', '_tech2']) j)
       and (stripe_checkout_session_id is not null or stripe_payment_intent_id is not null
         or stripe_payout_id is not null
         or stripe_account_id <> 'acct_fixture' || upper(left(company_id::text, 1))) $$,
  'what the office requested holds no Stripe id but the account of its subcontractor');
select is_empty(
  $$ select 1 from public.deposits d, office o
     where d.id in (pg_temp.dep(o.held1), pg_temp.dep(o.held2))
       and d.stripe_payout_id is not null $$,
  'and a release records no payout id');

-- ---------------------------------------------------------------------------------------------
-- request_deposit
-- ---------------------------------------------------------------------------------------------

delete from public.deposits;

create temp table before_refusals as select pg_temp.written() as w;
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
  pg_temp.call('a_manager', pg_temp.request(tests.job('a_open'), 'a1', v.amount)),
  '^' || v.code || ' ', v.what || ' is refused')
from (values
  ('an amount of 4.99', '499', '23514'),
  ('an amount of 500.01', '50001', '23514'),
  ('a negative amount', '-500', '23514'),
  ('an amount of zero', '0', '23514'),
  ('the largest integer', '2147483647', '23514'),
  ('a fraction of a minor unit', '500.5', '22P02'),
  ('no amount', null, '23502')
) v(what, amount, code);
select is(pg_temp.written(), (select w from before_refusals), 'no refused call wrote anything');

create temp table asked as
select pg_temp.call('a_manager', pg_temp.request(tests.job('a_tech1'))) as id;
select results_eq(
  $$ select company_id, job_id, subcontractor_id, amount_minor, fee_minor, currency,
       stripe_account_id, status::text, payout_epoch, requested_by
     from public.deposits where id = (select id::uuid from asked) $$,
  $$ values (tests.company('a'), tests.job('a_tech1'), pg_temp.sub('a1'), 15000, 1500, 'eur',
       'acct_fixtureA', 'pending', 1, tests.uid('a_manager')) $$,
  'a deposit is pending, in euros, with the fee computed, the account copied and the requester');
select results_eq(
  $$ select num_nonnulls(stripe_checkout_session_id, stripe_payment_intent_id,
       stripe_payout_id, paid_at, released_at, released_by, paid_out_at, returned_at,
       refunded_at)
     from public.deposits where id = (select id::uuid from asked) $$,
  array[0], 'and with nothing else yet');
select is(pg_temp.call('a_manager', pg_temp.request(tests.job('a_tech1'))),
  '23505 job already has an active deposit',
  'a second request for the job is refused while the first is active');

update public.subcontractors set stripe_account_id = 'acct_fixtureMoved'
where id = pg_temp.sub('a1');
select is(
  (select stripe_account_id from public.deposits where id = (select id::uuid from asked)),
  'acct_fixtureA', 'a later account of the subcontractor leaves a deposit as it was');
update public.subcontractors set stripe_account_id = 'acct_fixtureA'
where id = pg_temp.sub('a1');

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

-- What frees the job again, and what does not. A returned payout leaves money held; a refunded
-- deposit and a late payment do not stand in the way. Made two days ago, so that only the
-- requests below count towards the limit of the day.
create temp table refill as
select v.status, v.returned, v.refunded, v.expected, v.what,
  pg_temp.make(v.status, 'a', '2 days') as n
from (values
  ('expired', false, false, '^[0-9a-f-]{36}$', 'takes a new one'),
  ('failed', false, false, '^[0-9a-f-]{36}$', 'takes a new one'),
  ('paid_out', false, false, '^[0-9a-f-]{36}$', 'takes a new one'),
  ('refunded', false, false, '^[0-9a-f-]{36}$', 'takes a new one'),
  ('paid_late', false, false, '^[0-9a-f-]{36}$', 'takes a new one'),
  ('refunded', false, true, '^[0-9a-f-]{36}$', 'takes a new one'),
  ('pending', false, true, '^[0-9a-f-]{36}$', 'takes a new one'),
  ('released', false, true, '^[0-9a-f-]{36}$', 'takes a new one'),
  ('released', true, true, '^[0-9a-f-]{36}$', 'takes a new one'),
  ('paid_out', false, true, '^[0-9a-f-]{36}$', 'takes a new one'),
  ('pending', false, false, '^23505 job already has an active deposit$', 'takes no other'),
  ('paid', false, false, '^23505 job already has an active deposit$', 'takes no other'),
  ('released', false, false, '^23505 job already has an active deposit$', 'takes no other'),
  ('paid', true, false, '^23505 job already has an active deposit$', 'takes no other'),
  ('released', true, false, '^23505 job already has an active deposit$', 'takes no other')
) v(status, returned, refunded, expected, what);
update public.deposits set returned_at = now()
where id in (select pg_temp.dep(n) from refill where returned);
update public.deposits set refunded_at = now()
where id in (select pg_temp.dep(n) from refill where refunded);
select matches(
  pg_temp.call('a_manager', pg_temp.request(pg_temp.job_of(r.n))), r.expected,
  'after a deposit that is ' || r.status
    || case when r.returned then ' again after a returned payout' else '' end
    || case when r.refunded then ' with a refund recorded' else '' end
    || ' the job ' || r.what)
from refill r
order by r.n;

-- Twenty requests of a company a day, whatever became of them.
delete from public.deposits;
create function pg_temp.request_and_close(times int) returns int language plpgsql as $$
declare
  answer text;
  made int := 0;
begin
  for i in 1..times loop
    answer := pg_temp.call('a_manager', pg_temp.request(tests.job('a_open')));
    if answer !~ '^[0-9a-f-]{36}$' then return made; end if;
    update public.deposits set status = 'expired' where id = answer::uuid;
    made := made + 1;
  end loop;
  return made;
end $$;

-- Deposits of yesterday, up to a second before midnight UTC, are not of today.
insert into public.deposits (company_id, job_id, subcontractor_id, amount_minor, fee_minor,
  currency, stripe_account_id, status, requested_by, created_at)
select tests.company('a'), tests.job('a_open'), pg_temp.sub('a1'), 500, 50, 'eur',
  'acct_fixtureA', 'expired', tests.uid('a_manager'),
  (date_trunc('day', now() at time zone 'utc') at time zone 'utc') - interval '1 second'
from generate_series(1, 25);

select is(pg_temp.request_and_close(20), 20, 'a company makes 20 requests in a day');
select is(pg_temp.call('a_manager', pg_temp.request(tests.job('a_open'))),
  'P0003 daily deposit limit reached', 'the 21st is refused');
select is(pg_temp.call('a_admin', pg_temp.request(tests.job('a_tech1'))),
  'P0003 daily deposit limit reached', 'for every job and requester of the company');
select matches(pg_temp.call('b_manager', pg_temp.request(tests.job('b_open'), 'b1')),
  '^[0-9a-f-]{36}$', 'while the other company is not affected');

-- ---------------------------------------------------------------------------------------------
-- expire_deposit
-- ---------------------------------------------------------------------------------------------

delete from public.deposits;

create temp table young as
select v.what, pg_temp.make('pending', 'a', v.age) as n
from (values ('just requested', interval '0'),
  ('35 minutes 1 second old', interval '35 minutes 1 second'),
  ('24 hours old', interval '24 hours'),
  ('24 hours 5 minutes old to the second', interval '24 hours 5 minutes')) v(what, age);
select is(pg_temp.call('a_manager', pg_temp.expire(n)), 'false',
  'a pending deposit ' || what || ' cannot be expired') from young order by n;
select is(pg_temp.status(n), 'pending', 'and stays pending: ' || what) from young order by n;

create temp table old as
select pg_temp.make('pending', 'a', '24 hours 5 minutes 1 second') as n;
select is(pg_temp.call('a_manager', pg_temp.expire((select n from old))), 'true',
  'one more than 24 hours and 5 minutes old can');
select is(pg_temp.status((select n from old)), 'expired', 'and is then expired');
select is(pg_temp.call('a_manager', pg_temp.expire((select n from old))), 'false', 'once');
select is(pg_temp.call('a_manager', pg_temp.expire(pg_temp.make(s, 'a', '2 days'))), 'false',
  'a deposit that is ' || s || ' cannot be expired')
from unnest(array['paid', 'released', 'paid_out', 'failed', 'refunded', 'paid_late']) s;

-- ---------------------------------------------------------------------------------------------
-- release_deposit: the reservation
-- ---------------------------------------------------------------------------------------------

delete from public.deposits;

create temp table held as select pg_temp.make('paid') as n;

create function pg_temp.release_while(n bigint, job_status text) returns text
language plpgsql as $$
declare
  answer text;
begin
  perform pg_temp.set_job(n, job_status);
  answer := pg_temp.call('a_manager', pg_temp.release(n));
  perform pg_temp.set_job(n, 'done');
  return answer;
end $$;
select is(pg_temp.release_while((select n from held), s), '23514 job is not done',
  'a deposit is not released while the job is ' || s)
from unnest(array['scheduled', 'assigned', 'in_progress', 'cancelled']) s;
select is(pg_temp.status((select n from held)), 'paid', 'it is still held');

select is(pg_temp.call('a_manager', pg_temp.release((select n from held))), '1',
  'once the job is done the release answers with the payout epoch');
select results_eq(
  $$ select status::text, payout_epoch, stripe_payout_id, released_by, released_at = now()
     from public.deposits where id = pg_temp.dep((select n from held)) $$,
  $$ values ('released', 1, null::text, tests.uid('a_manager'), true) $$,
  'the deposit is released, with who and when, and without a payout id');

create temp table reserved as select pg_temp.version((select n from held)) as v;
select is(pg_temp.call('a_admin', pg_temp.release((select n from held))), '1',
  'asking again is a retry: the same epoch');
select is(pg_temp.version((select n from held)), (select v from reserved),
  'and nothing is written');
select is(pg_temp.release_while((select n from held), 'in_progress'), '23514 job is not done',
  'a retry needs a finished job too');

select is(pg_temp.call('a_manager', pg_temp.release(pg_temp.make(s))), 'null',
  'a deposit that is ' || s || ' cannot be released')
from unnest(array['pending', 'paid_out', 'expired', 'failed', 'refunded', 'paid_late']) s;
create temp table recorded as select pg_temp.make('released') as n;
update public.deposits set stripe_payout_id = 'po_fixtureRecorded'
where id = pg_temp.dep((select n from recorded));
select is(pg_temp.call('a_manager', pg_temp.release((select n from recorded))), 'null',
  'nor a released one that has a payout id');

-- ---------------------------------------------------------------------------------------------
-- apply_stripe_event: every event in every status
-- ---------------------------------------------------------------------------------------------

delete from public.deposits;
delete from public.outbound_events;
delete from public.stripe_events;

-- Which statuses each event moves a deposit from, and where to; what it answers elsewhere.
create temp table event_kind (event text primary key, type text, moves jsonb, outcome text);
insert into event_kind values
  ('completed and paid', 'checkout.session.completed',
   '{"pending": "paid", "expired": "paid_late", "failed": "paid_late"}', 'out_of_order'),
  ('completed, not yet paid', 'checkout.session.completed', '{}', 'ignored'),
  ('async_payment_succeeded', 'checkout.session.async_payment_succeeded',
   '{"pending": "paid", "expired": "paid_late", "failed": "paid_late"}', 'out_of_order'),
  ('async_payment_failed', 'checkout.session.async_payment_failed', '{"pending": "failed"}',
   'out_of_order'),
  ('expired', 'checkout.session.expired', '{"pending": "expired"}', 'out_of_order'),
  ('payout.paid', 'payout.paid', '{"released": "paid_out"}', 'out_of_order'),
  ('payout.failed', 'payout.failed', '{"released": "paid", "paid_out": "paid"}',
   'out_of_order'),
  ('payout.canceled', 'payout.canceled', '{"released": "paid", "paid_out": "paid"}',
   'out_of_order'),
  ('full refund', 'charge.refunded',
   '{"pending": "pending", "paid": "refunded", "released": "released", "paid_out": "paid_out",
     "paid_late": "refunded"}',
   'out_of_order'),
  ('partial refund', 'charge.refunded', '{}', 'ignored'),
  ('unknown type', 'payout.created', '{}', 'ignored');

create function pg_temp.object_of(p_event text, n bigint) returns jsonb language sql as $$
  select case
    when p_event like 'payout.%' or p_event = 'unknown type' then pg_temp.payout(n)
    when p_event = 'full refund' then pg_temp.charge(n)
    when p_event = 'partial refund'
      then pg_temp.charge(n, '{"amount_refunded": 14999, "refunded": false}')
    when p_event = 'completed, not yet paid'
      then pg_temp.session(n, '{"payment_status": "unpaid"}')
    else pg_temp.session(n)
  end
$$;

-- '<outcome>, <status afterwards>', with a mark when a refused event changed anything else.
create function pg_temp.moved(p_status text, p_event text) returns text language plpgsql as $$
declare
  n bigint := pg_temp.make(p_status);
  k event_kind;
  before text := pg_temp.version(n);
  outcome text;
begin
  select * into k from event_kind e where e.event = p_event;
  outcome := pg_temp.apply(pg_temp.new_event(), k.type,
    case when k.type like 'payout.%' then 'acct_fixtureA' end,
    pg_temp.object_of(p_event, n));
  return format('%s, %s%s', outcome, pg_temp.status(n),
    case when outcome <> 'applied' and pg_temp.version(n) <> before then ' CHANGED' end);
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
  'the two events that marked a deposit paid emitted one outbound event each, no late one did');
select results_eq(
  'select outcome, count(*)::int from public.stripe_events group by 1 order by 1',
  $$ values ('applied', 18), ('ignored', 24), ('out_of_order', 46) $$,
  'every event is recorded with its outcome');

-- ---------------------------------------------------------------------------------------------
-- apply_stripe_event: what it stores, the outbound event, duplicates
-- ---------------------------------------------------------------------------------------------

delete from public.deposits;
delete from public.outbound_events;
delete from public.stripe_events;
delete from public.demo_runs;

-- One deposit on a job with an inquiry (Robin Sample), as request_deposit leaves it.
create temp table flow as
select pg_temp.make('pending', 'a', '0', tests.inquiry('a1')) as n;
update public.deposits set stripe_checkout_session_id = null, stripe_payment_intent_id = null
where id = pg_temp.dep((select n from flow));

select is(pg_temp.apply('evt_fixture_paid', 'checkout.session.completed', null,
    pg_temp.session((select n from flow), '{"currency": "EUR"}')), 'applied',
  'a paid session applies, whatever the case of the currency');
select results_eq(
  $$ select status::text, paid_at = now(), stripe_checkout_session_id, stripe_payment_intent_id
     from public.deposits where id = pg_temp.dep((select n from flow)) $$,
  $$ select 'paid', true, 'cs_test_fixture' || n, 'pi_fixture' || n from flow $$,
  'the deposit is paid, with the time and the two ids of the event');
select results_eq(
  $$ select id, type, account, object_id, amount, currency, deposit_id, outcome,
       received_at = now()
     from public.stripe_events $$,
  $$ select 'evt_fixture_paid', 'checkout.session.completed', null::text, 'cs_test_fixture' || n,
       15000::bigint, 'eur', pg_temp.dep(n), 'applied', true from flow $$,
  'the event is recorded with its object, amount, currency and deposit id');

-- The outbound event
select results_eq(
  $$ select company_id, type, status, attempts, last_error, claimed_at, delivered_at
     from public.outbound_events $$,
  $$ values (tests.company('a'), 'deposit.paid', 'pending', 0, null::text, null::timestamptz,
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
  'Robin|Sample|@|555-|Secret title|Hidden Way|Alder|acct_|cs_|pi_',
  'it carries no name, address, phone number, title or Stripe id');

-- Duplicates
create temp table after_paid as select pg_temp.written() as w,
  tests.snapshot('public.stripe_events') as events,
  (select count(*) from public.demo_runs) as runs;
select is(pg_temp.apply('evt_fixture_paid', 'checkout.session.completed', null,
    pg_temp.session((select n from flow))), 'duplicate', 'the same event again is a duplicate');
select is(pg_temp.apply('evt_fixture_paid', 'checkout.session.expired', 'acct_fixtureA',
    pg_temp.session((select n from flow), '{"amount_total": 1}'), true), 'duplicate',
  'and so is any other delivery under its id');
select is(pg_temp.written(), (select w from after_paid),
  'a duplicate changes no deposit and emits nothing');
select is(tests.snapshot('public.stripe_events'), (select events from after_paid),
  'and leaves the record of the first delivery');
select is((select count(*) from public.demo_runs), (select runs from after_paid),
  'and is not a run');
select is(pg_temp.apply('evt_fixture_again', 'checkout.session.async_payment_succeeded', null,
    pg_temp.session((select n from flow))), 'out_of_order',
  'a second success under a new id is out of order');
select is((select count(*)::int from public.outbound_events), 1, 'and emits no second event');

-- Without an inquiry there is no customer; a PaymentIntent that is not an id is left out.
create temp table bare as select pg_temp.make('pending') as n;
update public.deposits set stripe_payment_intent_id = null
where id = pg_temp.dep((select n from bare));
select is(pg_temp.apply(pg_temp.new_event(), 'checkout.session.completed', null,
    pg_temp.session((select n from bare), '{"payment_intent": {"id": "pi_expanded"}}')),
  'applied', 'a payment intent that is not an id does not stop the payment');
select is(pg_temp.row_of((select n from bare)) -> 'stripe_payment_intent_id', 'null'::jsonb,
  'and is not stored');
select is(
  (select o.payload #> '{data,customer}' from public.outbound_events o
   where o.payload #>> '{data,deposit_id}' = pg_temp.dep((select n from bare))::text),
  'null'::jsonb, 'the customer of a job without an inquiry is null');

-- A session that expires or fails leaves its ids behind.
create temp table gone as select pg_temp.make('pending') as n;
update public.deposits set stripe_checkout_session_id = null, stripe_payment_intent_id = null
where id = pg_temp.dep((select n from gone));
select is(pg_temp.apply(pg_temp.new_event(), 'checkout.session.expired', null,
    pg_temp.session((select n from gone), '{"payment_status": "unpaid"}')
      - 'amount_total' - 'currency' - 'metadata' - 'payment_intent'), 'applied',
  'an expiry is bound by the client reference alone');
select is(pg_temp.row_of((select n from gone)) ->> 'stripe_checkout_session_id',
  'cs_test_fixture' || (select n from gone), 'and stores the session id');

-- What an object holds is stored only in the shape it should have.
select is(pg_temp.apply('evt_fixture_shapes', 'payout.created', 'acct_fixtureA',
    '{"id": "po_shapes", "amount": "13500", "currency": "euros",
      "metadata": {"deposit_id": "not-a-uuid"}}'), 'ignored', 'an odd object');
select results_eq(
  $$ select account, object_id, amount, currency, deposit_id from public.stripe_events
     where id = 'evt_fixture_shapes' $$,
  $$ values ('acct_fixtureA', 'po_shapes', null::bigint, null::text, null::uuid) $$,
  'keeps its account and id, and none of the rest');
select is(pg_temp.apply('evt_fixture_huge', 'payout.created', null,
    '{"amount": 1e30, "metadata": "text"}'), 'ignored', 'an amount beyond any integer');
select is((select amount from public.stripe_events where id = 'evt_fixture_huge'), null,
  'is not stored either');
select is(pg_temp.apply('evt_fixture_refundrow', 'charge.refunded', null,
    pg_temp.charge(0, '{"amount_refunded": 700, "refunded": false}')), 'ignored',
  'a partial refund');
select results_eq(
  $$ select object_id, amount, currency from public.stripe_events
     where id = 'evt_fixture_refundrow' $$,
  $$ values ('ch_fixture0', 700::bigint, 'eur') $$, 'keeps what was refunded');
select is(pg_temp.apply('evt_fixture_fullrow', 'charge.refunded', null, pg_temp.charge(0)),
  'ignored', 'a full refund of a payment that no deposit has yet');
select results_eq(
  $$ select id, refunded_payment_intent_id from public.stripe_events
     where id in ('evt_fixture_fullrow', 'evt_fixture_refundrow') order by id $$,
  $$ values ('evt_fixture_fullrow', 'pi_fixture0'), ('evt_fixture_refundrow', null) $$,
  'keeps its PaymentIntent, for the paid event that may follow; a partial one does not');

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

-- ---------------------------------------------------------------------------------------------
-- apply_stripe_event: what binds an event to a deposit, one near miss per field
-- ---------------------------------------------------------------------------------------------

delete from public.deposits;
delete from public.outbound_events;
delete from public.stripe_events;
delete from public.demo_runs;

-- Deposit p is pending, r released; each has a twin of the same amount and account. b is of the
-- other company.
-- x has expired and f has failed: a late payment has to pass the same checks.
create temp table bind as
select pg_temp.make('pending') as p, pg_temp.make('pending') as p_twin,
  pg_temp.make('expired') as x, pg_temp.make('failed') as f,
  pg_temp.make('released') as r, pg_temp.make('released') as r_twin,
  pg_temp.make('released', 'b') as b;
create temp table bind_before as select pg_temp.written() as w;

create temp table near (
  k serial, what text, type text, account text, object jsonb, livemode boolean, expected text);

-- Checkout events that would pay the deposit but for one thing.
insert into near (what, type, account, object, livemode, expected)
select v.what, t.type, v.account, v.object, false, 'mismatch'
from bind,
  unnest(array['checkout.session.completed', 'checkout.session.async_payment_succeeded'])
    t(type),
  unnest(array[p, x, f]) subject(n),
  lateral (values
    ('the client reference of another deposit', null::text,
     pg_temp.session(subject.n, jsonb_build_object('client_reference_id', pg_temp.dep(p_twin)))),
    ('the metadata of another deposit', null,
     pg_temp.session(subject.n, jsonb_build_object('metadata',
       jsonb_build_object('deposit_id', pg_temp.dep(p_twin))))),
    ('no deposit id in the metadata', null, pg_temp.session(subject.n, '{"metadata": {}}')),
    ('no metadata', null, pg_temp.session(subject.n) - 'metadata'),
    ('an amount one short', null, pg_temp.session(subject.n, '{"amount_total": 14999}')),
    ('an amount one over', null, pg_temp.session(subject.n, '{"amount_total": 15001}')),
    ('the amount as text', null, pg_temp.session(subject.n, '{"amount_total": "15000"}')),
    ('no amount', null, pg_temp.session(subject.n) - 'amount_total'),
    ('another currency', null, pg_temp.session(subject.n, '{"currency": "usd"}')),
    ('no currency', null, pg_temp.session(subject.n) - 'currency'),
    ('no session id', null, pg_temp.session(subject.n) - 'id'),
    ('a session id of live mode', null, pg_temp.session(subject.n, '{"id": "cs_live_abc"}')),
    ('a session id of another kind', null, pg_temp.session(subject.n, '{"id": "sess_abc"}'))
  ) v(what, account, object);
-- A session inside a connected account is never ours, that of the subcontractor included.
insert into near (what, type, account, object, livemode, expected)
select v.what, t.type, v.account, pg_temp.session(subject.n), false, 'mismatch'
from bind, unnest(array[p, x, f]) subject(n),
  unnest(array['checkout.session.completed', 'checkout.session.async_payment_succeeded',
    'checkout.session.expired', 'checkout.session.async_payment_failed']) t(type),
  (values ('the account of its subcontractor', 'acct_fixtureA'),
    ('the account of another one', 'acct_fixtureB')) v(what, account);
-- Without a client reference to an existing deposit there is nothing to bind to.
insert into near (what, type, account, object, livemode, expected)
select v.what, t.type, null, v.object, false, 'ignored'
from bind,
  unnest(array['checkout.session.completed', 'checkout.session.async_payment_succeeded',
    'checkout.session.expired', 'checkout.session.async_payment_failed']) t(type),
  lateral (values
    ('no client reference', pg_temp.session(p) - 'client_reference_id'),
    ('a client reference that is no uuid', pg_temp.session(p,
      '{"client_reference_id": "order-7"}')),
    ('the client reference of no deposit', pg_temp.session(p,
      '{"client_reference_id": "dddddddd-7777-4000-8000-999999999999"}'))
  ) v(what, object);

-- Payout events that would move the released deposit but for one thing.
insert into near (what, type, account, object, livemode, expected)
select v.what, t.type, v.account, v.object, false, v.expected
from bind,
  unnest(array['payout.paid', 'payout.failed', 'payout.canceled']) t(type),
  lateral (values
    ('another account', 'acct_fixtureB', pg_temp.payout(r), 'mismatch'),
    ('no account', null, pg_temp.payout(r), 'mismatch'),
    ('the deposit id of another company', 'acct_fixtureA',
     pg_temp.payout(r, jsonb_build_object('metadata', pg_temp.stamp(b))), 'mismatch'),
    ('a later epoch', 'acct_fixtureA',
     pg_temp.payout(r, jsonb_build_object('metadata', pg_temp.stamp(r, '2'))), 'mismatch'),
    ('an earlier epoch', 'acct_fixtureA',
     pg_temp.payout(r, jsonb_build_object('metadata', pg_temp.stamp(r, '0'))), 'mismatch'),
    ('the epoch as a number', 'acct_fixtureA',
     pg_temp.payout(r, jsonb_build_object('metadata',
       jsonb_build_object('deposit_id', pg_temp.dep(r), 'payout_epoch', 1))), 'mismatch'),
    ('no epoch', 'acct_fixtureA',
     pg_temp.payout(r, jsonb_build_object('metadata',
       jsonb_build_object('deposit_id', pg_temp.dep(r)))), 'mismatch'),
    ('the amount before the fee', 'acct_fixtureA',
     pg_temp.payout(r, '{"amount": 15000}'), 'mismatch'),
    ('the amount as text', 'acct_fixtureA',
     pg_temp.payout(r, '{"amount": "13500"}'), 'mismatch'),
    ('no amount', 'acct_fixtureA', pg_temp.payout(r) - 'amount', 'mismatch'),
    ('another currency', 'acct_fixtureA',
     pg_temp.payout(r, '{"currency": "usd"}'), 'mismatch'),
    ('no currency', 'acct_fixtureA', pg_temp.payout(r) - 'currency', 'mismatch'),
    ('no payout id', 'acct_fixtureA', pg_temp.payout(r) - 'id', 'mismatch'),
    ('a payout id of another kind', 'acct_fixtureA',
     pg_temp.payout(r, '{"id": "tr_abc"}'), 'mismatch'),
    ('no deposit id', 'acct_fixtureA',
     pg_temp.payout(r, '{"metadata": {"payout_epoch": "1"}}'), 'ignored'),
    ('no metadata', 'acct_fixtureA', pg_temp.payout(r) - 'metadata', 'ignored'),
    ('a deposit id that is no uuid', 'acct_fixtureA',
     pg_temp.payout(r, '{"metadata": {"deposit_id": "7", "payout_epoch": "1"}}'), 'ignored'),
    ('the deposit id of no deposit', 'acct_fixtureA',
     pg_temp.payout(r, jsonb_build_object('metadata', pg_temp.stamp(999999))), 'ignored')
  ) v(what, account, object, expected);

-- A refund is bound by the stored PaymentIntent. p is made paid for these.
insert into near (what, type, account, object, livemode, expected)
select v.what, 'charge.refunded', v.account, v.object, false, v.expected
from bind, lateral (values
  ('an account on it', 'acct_fixtureA', pg_temp.charge(p_twin), 'mismatch'),
  ('the PaymentIntent of no deposit', null::text,
   pg_temp.charge(p_twin, '{"payment_intent": "pi_nobody"}'), 'ignored'),
  ('no PaymentIntent', null, pg_temp.charge(p_twin) - 'payment_intent', 'ignored'),
  ('nothing that says it is full', null, pg_temp.charge(p_twin) - 'refunded', 'ignored'),
  ('refunded as text', null, pg_temp.charge(p_twin, '{"refunded": "true"}'), 'ignored')
) v(what, account, object, expected);

-- A refund that overtook the paid event finds its pending deposit by the stamp on the payment.
-- q is such a deposit: no PaymentIntent yet.
create temp table unpaid as select pg_temp.make('pending') as q;
update public.deposits set stripe_checkout_session_id = null, stripe_payment_intent_id = null
where id = pg_temp.dep((select q from unpaid));
create function pg_temp.stamped_charge(n bigint, overrides jsonb default '{}') returns jsonb
language sql as $$
  select pg_temp.charge(n, jsonb_build_object('metadata',
    jsonb_build_object('deposit_id', pg_temp.dep(n)))) || overrides
$$;
insert into near (what, type, account, object, livemode, expected)
select v.what, 'charge.refunded', v.account, v.object, false, v.expected
from bind, unpaid, lateral (values
  ('a stamp and another amount', null::text,
   pg_temp.stamped_charge(q, '{"amount": 14999}'), 'mismatch'),
  ('a stamp and no amount', null, pg_temp.stamped_charge(q) - 'amount', 'mismatch'),
  ('a stamp and another currency', null,
   pg_temp.stamped_charge(q, '{"currency": "usd"}'), 'mismatch'),
  ('a stamp and no currency', null, pg_temp.stamped_charge(q) - 'currency', 'mismatch'),
  ('a stamp and no PaymentIntent', null,
   pg_temp.stamped_charge(q) - 'payment_intent', 'mismatch'),
  ('a stamp and an account', 'acct_fixtureA', pg_temp.stamped_charge(q), 'mismatch'),
  ('a stamp and only part refunded', null,
   pg_temp.stamped_charge(q, '{"refunded": false}'), 'ignored'),
  ('the stamp of no deposit', null,
   pg_temp.stamped_charge(999999, '{"payment_intent": "pi_nobody2"}'), 'ignored'),
  ('the stamp of a deposit that is past its payment', null,
   pg_temp.stamped_charge(r, '{"payment_intent": "pi_nobody3"}'), 'ignored')
) v(what, account, object, expected);

-- This is a test mode integration: nothing of live mode applies, whatever it says.
insert into near (what, type, account, object, livemode, expected)
select v.what, k.type, case when k.type like 'payout.%' then 'acct_fixtureA' end,
  pg_temp.object_of(k.event, case when k.type like 'payout.%' then r else p end),
  v.livemode, 'mismatch'
from bind, event_kind k,
  (values ('live mode', true), ('no mode', null::boolean)) v(what, livemode);
insert into near (what, type, account, object, livemode, expected)
select v.what, k.type, null, pg_temp.session(subject.n), v.livemode, 'mismatch'
from bind, unnest(array[x, f]) subject(n), event_kind k,
  (values ('live mode', true), ('no mode', null::boolean)) v(what, livemode)
where k.event in ('completed and paid', 'async_payment_succeeded');

update public.deposits set status = 'paid' where id = pg_temp.dep((select p_twin from bind));
update bind_before set w = pg_temp.written();

select is(pg_temp.apply('evt_near_' || k, type, account, object, livemode), expected,
  type || ' with ' || what || ' is ' || expected)
from (select * from near order by k) n;
select is(pg_temp.written(), (select w from bind_before), 'no near miss changed anything');
select is_empty(
  $$ select n.expected, e.outcome from near n
     join public.stripe_events e on e.id = 'evt_near_' || n.k
     where e.outcome <> n.expected $$,
  'each is recorded with its outcome');
select is(
  (select count(*)::int from public.stripe_events), (select count(*)::int from near),
  'all of them');
select is_empty(
  $$ select output from public.demo_runs
     where skill = 'stripe-connect-payouts'
       and output <> 'refused: event does not match the deposit' $$,
  'and only refusals reach the run log');

-- The same events apply when nothing is off.
select is(pg_temp.apply(pg_temp.new_event(), 'checkout.session.completed', null,
    pg_temp.session((select p from bind))), 'applied', 'the exact session pays the deposit');
select is(pg_temp.apply(pg_temp.new_event(), 'checkout.session.completed', null,
    pg_temp.session((select x from bind))), 'applied', 'and so is the expired one paid, late');
select is(pg_temp.apply(pg_temp.new_event(), 'checkout.session.async_payment_succeeded', null,
    pg_temp.session((select f from bind))), 'applied', 'and the failed one');
select is(pg_temp.status(n), 'paid_late', 'which are then paid late')
from bind, unnest(array[x, f]) n;
select is(pg_temp.payout_event('payout.paid', (select r from bind)), 'applied',
  'the exact payout pays the released one out');
select is(pg_temp.apply(pg_temp.new_event(), 'charge.refunded', null,
    pg_temp.charge((select p_twin from bind))), 'applied', 'the exact refund refunds');
select is(pg_temp.apply(pg_temp.new_event(), 'charge.refunded', null,
    pg_temp.stamped_charge((select q from unpaid))), 'applied',
  'and the exact stamp binds one that overtook the payment');

-- ---------------------------------------------------------------------------------------------
-- Releases and payouts that do not arrive
-- ---------------------------------------------------------------------------------------------

delete from public.deposits;
delete from public.outbound_events;
delete from public.stripe_events;
delete from public.demo_runs;

create temp table retry as select pg_temp.make('paid') as n;
select is(pg_temp.call('a_manager', pg_temp.release((select n from retry))), '1',
  'a deposit is released');
select is(pg_temp.payout_event('payout.failed', (select n from retry)), 'applied',
  'its payout fails');
select results_eq(
  $$ select status::text, payout_epoch, stripe_payout_id, released_at, released_by,
       returned_at = now(), paid_at is null
     from public.deposits where id = pg_temp.dep((select n from retry)) $$,
  $$ values ('paid', 2, null::text, null::timestamptz, null::uuid, true, true) $$,
  'it is held again, in the next epoch, with the release cleared');
select is(pg_temp.apply(pg_temp.new_event(), 'payout.paid', 'acct_fixtureA',
    pg_temp.payout((select n from retry),
      jsonb_build_object('metadata', pg_temp.stamp((select n from retry), '1')))), 'mismatch',
  'a late success of the failed payout does not match any more');
select is(pg_temp.call('a_manager', pg_temp.release((select n from retry))), '2',
  'it is released again, in the new epoch');
select is(pg_temp.call('a_manager', pg_temp.release((select n from retry))), '2',
  'and a retry answers the same');
select is(pg_temp.payout_event('payout.canceled', (select n from retry)), 'applied',
  'that payout is cancelled');
select is(pg_temp.call('a_admin', pg_temp.release((select n from retry))), '3',
  'and it is released a third time');
select is(pg_temp.payout_event('payout.paid', (select n from retry)), 'applied',
  'whose payout arrives');
select results_eq(
  $$ select status::text, payout_epoch, stripe_payout_id, paid_out_at = now()
     from public.deposits where id = pg_temp.dep((select n from retry)) $$,
  $$ select 'paid_out', 3, 'po_fixture' || n, true from retry $$,
  'with the payout id from the event and the time');
select is(pg_temp.payout_event('payout.failed', (select n from retry)), 'applied',
  'the bank returns it');
select results_eq(
  $$ select status::text, payout_epoch, stripe_payout_id, paid_out_at, released_at
     from public.deposits where id = pg_temp.dep((select n from retry)) $$,
  $$ values ('paid', 4, null::text, null::timestamptz, null::timestamptz) $$,
  'held again, in the fourth epoch');
select is(
  (select count(*)::int from public.outbound_events), 0,
  'none of that announces a payment');
select is(pg_temp.call('a_manager', pg_temp.request(pg_temp.job_of((select n from retry)))),
  '23505 job already has an active deposit',
  'its job takes no new deposit while the money is held');

-- The job may have taken another deposit before the bank returned the first one.
create temp table late_return as select pg_temp.make('paid_out') as n;
create temp table newer as
select pg_temp.call('a_manager', pg_temp.request(pg_temp.job_of((select n from late_return))))
  as id;
select matches((select id from newer), '^[0-9a-f-]{36}$',
  'a job whose deposit is paid out takes a new one');
select is(pg_temp.payout_event('payout.failed', (select n from late_return)), 'applied',
  'and the return of the first one still applies');
select results_eq(
  $$ select status::text from public.deposits
     where job_id = pg_temp.job_of((select n from late_return)) order by 1 $$,
  $$ values ('paid'), ('pending') $$, 'the returned one is held next to the new one');
select is(pg_temp.call('a_manager', pg_temp.release((select n from late_return))), '2',
  'and can still be released');

-- The account of a deposit is the one it was requested with.
create temp table moved_account as select pg_temp.make('released') as n;
select is(pg_temp.server_value(format(
    'select public.set_subcontractor_account(%L, ''acct_fixtureNew'')', pg_temp.sub('a1'))),
  'true', 'the subcontractor gets another account');
select is(pg_temp.apply(pg_temp.new_event(), 'payout.paid', 'acct_fixtureNew',
    pg_temp.payout((select n from moved_account))), 'mismatch',
  'a payout of the new account does not pay a deposit in flight');
select is(pg_temp.payout_event('payout.paid', (select n from moved_account)), 'applied',
  'one of the account of the deposit does');
update public.subcontractors set stripe_account_id = 'acct_fixtureA'
where id = pg_temp.sub('a1');
delete from private.connected_accounts;

-- ---------------------------------------------------------------------------------------------
-- Refunds: after a full one, in whatever status it arrives, nothing is ever paid out again
-- ---------------------------------------------------------------------------------------------

delete from public.deposits;
delete from public.outbound_events;
delete from public.stripe_events;

-- What the refund answers in each status, what it leaves, and whether it is kept on the deposit.
create temp table refunded_in (status text, outcome text, leaves text, kept boolean);
insert into refunded_in values
  ('pending', 'applied', 'pending', true),
  ('paid', 'applied', 'refunded', true),
  ('released', 'applied', 'released', true),
  ('paid_out', 'applied', 'paid_out', true),
  ('expired', 'out_of_order', 'expired', false),
  ('failed', 'out_of_order', 'failed', false),
  ('refunded', 'out_of_order', 'refunded', false),
  ('paid_late', 'applied', 'refunded', true);

-- What can happen next. Where a status has no row here, a release answers null, an event is out
-- of order and the status stays.
create temp table next_step (step text, type text);
insert into next_step values
  ('release', null), ('release twice', null), ('payout.paid', 'payout.paid'),
  ('payout.failed', 'payout.failed'), ('payout.canceled', 'payout.canceled'),
  ('the paid event', 'checkout.session.completed'),
  ('the delayed paid event', 'checkout.session.async_payment_succeeded');
create temp table moves (status text, step text, answer text, leaves text);
insert into moves values
  ('pending', 'the paid event', 'applied', 'refunded'),
  ('pending', 'the delayed paid event', 'applied', 'refunded'),
  -- The refund came before the payment of a closed request: nothing is left to refund.
  ('expired', 'the paid event', 'applied', 'refunded'),
  ('expired', 'the delayed paid event', 'applied', 'refunded'),
  ('failed', 'the paid event', 'applied', 'refunded'),
  ('failed', 'the delayed paid event', 'applied', 'refunded'),
  ('released', 'payout.paid', 'applied', 'paid_out'),
  ('released', 'payout.failed', 'applied', 'refunded'),
  ('released', 'payout.canceled', 'applied', 'refunded'),
  ('paid_out', 'payout.failed', 'applied', 'refunded'),
  ('paid_out', 'payout.canceled', 'applied', 'refunded');

-- '<refund outcome>, <status>, <kept> / <answer of the step>, <status> / <a release at the end>'
create function pg_temp.after_refund(p_status text, p_step text) returns text
language plpgsql as $$
declare
  n bigint := pg_temp.make(p_status);
  k next_step;
  refund text;
  refunded text;
  answer text;
begin
  select * into k from next_step s where s.step = p_step;
  refund := pg_temp.apply(pg_temp.new_event(), 'charge.refunded', null, pg_temp.charge(n));
  refunded := format('%s, %s, %s', refund, pg_temp.status(n),
    (pg_temp.row_of(n) ->> 'refunded_at') is not null);
  if k.type is null then
    answer := pg_temp.call('a_manager', pg_temp.release(n));
    if p_step = 'release twice' then
      answer := pg_temp.call('a_admin', pg_temp.release(n));
    end if;
  elsif k.type like 'payout.%' then
    answer := pg_temp.payout_event(k.type, n);
  else
    answer := pg_temp.apply(pg_temp.new_event(), k.type, null, pg_temp.session(n));
  end if;
  return format('%s / %s, %s / %s', refunded, answer, pg_temp.status(n),
    pg_temp.call('a_manager', pg_temp.release(n)));
end $$;

select is(
  pg_temp.after_refund(r.status, s.step),
  format('%s, %s, %s / %s, %s / null', r.outcome, r.leaves,
    case when r.kept then 't' else 'f' end,
    coalesce(m.answer, case when s.type is null then 'null' else 'out_of_order' end),
    coalesce(m.leaves, r.leaves)),
  'a full refund of a deposit that is ' || r.status || ', then ' || s.step)
from refunded_in r
cross join next_step s
left join moves m on m.status = r.status and m.step = s.step;

select is((select count(*)::int from public.outbound_events), 0,
  'no refunded deposit is ever announced as paid');
-- So many requests in a day would be over the limit.
delete from public.deposits;

-- The reservation made before the refund: its retry is refused, with a job done or not.
create temp table reserved_first as select pg_temp.make('paid') as n;
select is(pg_temp.call('a_manager', pg_temp.release((select n from reserved_first))), '1',
  'a payout is reserved');
select is(pg_temp.apply(pg_temp.new_event(), 'charge.refunded', null,
    pg_temp.charge((select n from reserved_first))), 'applied', 'and then the payment refunded');
create temp table refunded_reserved as
select pg_temp.version((select n from reserved_first)) as v;
select is(pg_temp.call('a_manager', pg_temp.release((select n from reserved_first))), 'null',
  'the retry of the release is refused');
select is(pg_temp.version((select n from reserved_first)), (select v from refunded_reserved),
  'and writes nothing');
select pg_temp.set_job((select n from reserved_first), 'in_progress');
select is(pg_temp.call('a_manager', pg_temp.release((select n from reserved_first))), 'null',
  'with no word of the job either');
select is(pg_temp.apply(pg_temp.new_event(), 'charge.refunded', null,
    pg_temp.charge((select n from reserved_first))), 'out_of_order',
  'a second refund event changes nothing');

-- A payout that comes back after the refund: the money ends with the refund.
create temp table came_back as select pg_temp.make('released') as n;
select is(pg_temp.apply(pg_temp.new_event(), 'charge.refunded', null,
    pg_temp.charge((select n from came_back))), 'applied', 'a released deposit is refunded');
select is(pg_temp.payout_event('payout.paid', (select n from came_back)), 'applied',
  'its payout is still recorded');
select is(pg_temp.payout_event('payout.failed', (select n from came_back)), 'applied',
  'and then returned by the bank');
select results_eq(
  $$ select status::text, refunded_at = now(), payout_epoch, stripe_payout_id, released_at,
       paid_out_at, returned_at = now()
     from public.deposits where id = pg_temp.dep((select n from came_back)) $$,
  $$ values ('refunded', true, 2, null::text, null::timestamptz, null::timestamptz, true) $$,
  'it ends refunded, not held again');
select matches(
  pg_temp.call('a_manager', pg_temp.request(pg_temp.job_of((select n from came_back)))),
  '^[0-9a-f-]{36}$', 'and its job takes a new deposit');

create temp table partly as select pg_temp.make('paid') as n;
select is(pg_temp.apply(pg_temp.new_event(), 'charge.refunded', null,
    pg_temp.charge((select n from partly),
      '{"amount_refunded": 100, "refunded": false}')), 'ignored', 'a partial refund');
select is(pg_temp.call('a_manager', pg_temp.release((select n from partly))), '1',
  'leaves the deposit to be released');

-- The refund overtakes the paid event, on a deposit as request_deposit leaves it. With the stamp
-- on the payment it is kept at once; without it, the event is remembered until the paid one.
create function pg_temp.requested() returns bigint language plpgsql as $$
declare
  n bigint := pg_temp.make('pending');
begin
  update public.deposits set stripe_checkout_session_id = null, stripe_payment_intent_id = null
  where id = pg_temp.dep(n);
  return n;
end $$;

create temp table overtaken as
select v.how, v.paid, v.object_of, pg_temp.requested() as n
from (values
  ('with a stamp', 'checkout.session.completed', 'stamped'),
  ('with a stamp', 'checkout.session.async_payment_succeeded', 'stamped'),
  ('without a stamp', 'checkout.session.completed', 'bare'),
  ('without a stamp', 'checkout.session.async_payment_succeeded', 'bare')
) v(how, paid, object_of);
delete from public.demo_runs;

select is(pg_temp.apply(pg_temp.new_event(), 'charge.refunded', null,
    case object_of when 'stamped' then pg_temp.stamped_charge(n) else pg_temp.charge(n) end),
  case object_of when 'stamped' then 'applied' else 'ignored' end,
  'a refund ' || how || ' that arrives before ' || paid)
from overtaken order by n;
select is(
  format('%s %s', pg_temp.status(n), (pg_temp.row_of(n) ->> 'refunded_at') is not null),
  case object_of when 'stamped' then 'pending t' else 'pending f' end,
  how || ', the deposit still waits for its payment')
from overtaken order by n;
select is(pg_temp.apply(pg_temp.new_event(), paid, null, pg_temp.session(n)), 'applied',
  how || ', ' || paid || ' then applies')
from overtaken order by n;
select results_eq(
  format($$ select status::text, refunded_at = now(), paid_at = now(),
       stripe_checkout_session_id, stripe_payment_intent_id
     from public.deposits where id = %L $$, pg_temp.dep(n)),
  format($$ values ('refunded', true, true, %L, %L) $$, 'cs_test_fixture' || n,
    'pi_fixture' || n),
  how || ', after ' || paid || ' it is refunded, with the ids of the payment')
from overtaken order by n;
select is(pg_temp.call('a_manager', pg_temp.release(n)), 'null',
  how || ', it cannot be released')
from overtaken order by n;
select is((select count(*)::int from public.outbound_events), 0,
  'and no payment is announced');
select is(
  (select count(*)::int from public.demo_runs
   where skill = 'stripe-connect-payouts' and output = 'deposit refunded; nothing to pay out'),
  6, 'the refunds that found a deposit and the four payments each say so in the log');

-- What is not a full refund of this payment does not count against it.
create temp table unaffected as
select v.what, v.account, v.live, v.object_of, pg_temp.requested() as n
from (values
  ('a partial refund', null::text, false, '{"refunded": false}'::jsonb),
  ('a refund on a connected account', 'acct_fixtureA', false, '{}'),
  ('a refund of live mode', null, true, '{}'),
  ('the refund of another payment', null, false, '{"payment_intent": "pi_another"}')
) v(what, account, live, object_of);
select ok(pg_temp.apply(pg_temp.new_event(), 'charge.refunded', account,
    pg_temp.charge(n, object_of), live) in ('ignored', 'mismatch'),
  what || ' arrives first') from unaffected order by n;
select is(pg_temp.apply(pg_temp.new_event(), 'checkout.session.completed', null,
    pg_temp.session(n)), 'applied', what || ': the payment applies') from unaffected order by n;
select is(pg_temp.status(n), 'paid', what || ': and the deposit is paid')
from unaffected order by n;

-- A released deposit keeps its status after a refund, but no longer holds its job: it can never
-- be paid out, and no payout event may ever come.
delete from public.deposits;
create temp table freed as select pg_temp.make('paid') as n;
select is(pg_temp.call('a_manager', pg_temp.release((select n from freed))), '1',
  'a payout is reserved and never made');
select is(pg_temp.apply(pg_temp.new_event(), 'charge.refunded', null,
    pg_temp.charge((select n from freed))), 'applied', 'and the payment refunded');
create temp table second_try as
select pg_temp.call('a_manager', pg_temp.request(pg_temp.job_of((select n from freed)))) as id;
select matches((select id from second_try), '^[0-9a-f-]{36}$',
  'its job accepts a new request');
select is(pg_temp.status((select n from freed)), 'released', 'the old one stays as it was');
select is(pg_temp.call('a_manager', pg_temp.release((select n from freed))), 'null',
  'and can still not be released');
select is(pg_temp.request_and_close(18), 18, 'the daily limit counts both of them');
select is(pg_temp.call('a_manager', pg_temp.request(tests.job('a_open'))),
  'P0003 daily deposit limit reached', 'so 18 more requests are all that the day has');
-- The new one goes all the way while the old one is still marked released.
select is(pg_temp.apply(pg_temp.new_event(), 'checkout.session.completed', null,
    pg_temp.session(0, jsonb_build_object('id', 'cs_test_fixtureSecond',
      'payment_intent', 'pi_fixtureSecond', 'client_reference_id', id,
      'metadata', jsonb_build_object('deposit_id', id)))), 'applied', 'the new one is paid')
from second_try;
select is(pg_temp.call('a_manager',
    format('select public.release_deposit(%L)', id)), '1', 'and released')
from second_try;

-- ---------------------------------------------------------------------------------------------
-- A payment that arrives after its request was closed is recorded, never dropped
-- ---------------------------------------------------------------------------------------------

delete from public.deposits;
delete from public.outbound_events;
delete from public.stripe_events;
delete from public.demo_runs;

-- Deposits as request_deposit leaves them, each closed in one of the three ways; a day old, so
-- that expire_deposit may close them and they stay out of the limit of the day.
create temp table late as
select v.closed, w.paid, pg_temp.make('pending', 'a', '25 hours') as n
from (values ('by the expiry event'), ('by a failed payment'), ('by expire_deposit')) v(closed),
  (values ('checkout.session.completed'),
    ('checkout.session.async_payment_succeeded')) w(paid);
update public.deposits set stripe_checkout_session_id = null, stripe_payment_intent_id = null
where id in (select pg_temp.dep(n) from late);

create function pg_temp.close(n bigint, how text) returns text language sql as $$
  select case how
    when 'by expire_deposit' then pg_temp.call('a_manager', pg_temp.expire(n))
    else pg_temp.apply(pg_temp.new_event(),
      case how when 'by the expiry event' then 'checkout.session.expired'
        else 'checkout.session.async_payment_failed' end,
      null, pg_temp.session(n, '{"payment_status": "unpaid"}') - 'payment_intent')
  end
$$;

select is(pg_temp.close(n, closed), case closed when 'by expire_deposit' then 'true'
    else 'applied' end, 'a request is closed ' || closed)
from late order by n;
delete from public.demo_runs;

select is(pg_temp.apply('evt_fixture_late' || n, paid, null, pg_temp.session(n)), 'applied',
  'closed ' || closed || ', ' || paid || ' is still recorded')
from late order by n;
select results_eq(
  format($$ select status::text, paid_at = now(), refunded_at, stripe_checkout_session_id,
       stripe_payment_intent_id
     from public.deposits where id = %L $$, pg_temp.dep(n)),
  format($$ values ('paid_late', true, null::timestamptz, %L, %L) $$, 'cs_test_fixture' || n,
    'pi_fixture' || n),
  'closed ' || closed || ', after ' || paid || ' it is paid late, with the ids of the payment')
from late order by n;
select is((select count(*)::int from public.outbound_events), 0,
  'no late payment is announced as a deposit that was paid');
select is(
  (select count(*)::int from public.demo_runs
   where skill = 'stripe-connect-payouts' and result = 'ok'
     and output = 'payment arrived after the request was closed; refund due'),
  6, 'each says in the log that a refund is due');

create temp table late_before as select pg_temp.written() as w;
select is(pg_temp.apply('evt_fixture_late' || n, paid, null, pg_temp.session(n)), 'duplicate',
  'the same late payment again is a duplicate') from late order by n;
select is(pg_temp.apply(pg_temp.new_event(), paid, null, pg_temp.session(n)), 'out_of_order',
  'and under a new id is out of order') from late order by n;
select is(pg_temp.call('a_manager', pg_temp.release(n)), 'null',
  'closed ' || closed || ', a late payment is never released')
from late order by n;
select is(pg_temp.written(), (select w from late_before), 'none of that wrote anything');

-- The job may have a new request by the time the old payment arrives.
create temp table replaced as
select pg_temp.make('expired', 'a', '2 days') as n;
create temp table replacement as
select pg_temp.call('a_manager', pg_temp.request(pg_temp.job_of((select n from replaced))))
  as id;
select is(pg_temp.apply(pg_temp.new_event(), 'checkout.session.completed', null,
    pg_temp.session((select n from replaced))), 'applied',
  'a late payment applies next to a newer request of its job');
select results_eq(
  $$ select id::text, status::text from public.deposits
     where job_id = pg_temp.job_of((select n from replaced)) order by 2 $$,
  $$ select id, 'pending' from replacement
     union all select pg_temp.dep(n)::text, 'paid_late' from replaced order by 2 $$,
  'which is left waiting for its own payment');

-- The refund of a late payment.
delete from public.demo_runs;
select is(pg_temp.apply(pg_temp.new_event(), 'charge.refunded', null,
    pg_temp.charge(n, '{"amount_refunded": 100, "refunded": false}')), 'ignored',
  'closed ' || closed || ', a partial refund of a late payment is ignored')
from late order by n;
select is(pg_temp.apply(pg_temp.new_event(), 'charge.refunded', null, pg_temp.charge(n)),
  'applied', 'closed ' || closed || ', the full refund applies')
from late order by n;
select is(
  format('%s %s', pg_temp.status(n), (pg_temp.row_of(n) ->> 'refunded_at') is not null),
  'refunded t', 'closed ' || closed || ', and it is refunded')
from late order by n;
select is(pg_temp.call('a_manager', pg_temp.release(n)), 'null', 'still never released')
from late order by n;
select is(
  (select count(*)::int from public.demo_runs
   where skill = 'stripe-connect-payouts' and output = 'deposit refunded; nothing to pay out'),
  6, 'each refund is in the log');

-- A refund that overtook the late payment, of a request that was closed with the refund already
-- on it or only remembered: it ends refunded, not due for one.
create temp table refunded_closed as
select v.how, pg_temp.make('pending', 'a', '25 hours') as n
from (values ('with a stamp before the expiry'), ('with a stamp after the expiry'),
  ('without a stamp after the expiry')) v(how);
update public.deposits set stripe_checkout_session_id = null, stripe_payment_intent_id = null
where id in (select pg_temp.dep(n) from refunded_closed);
select is(pg_temp.apply(pg_temp.new_event(), 'charge.refunded', null,
    pg_temp.stamped_charge(n)), 'applied', 'a refund ' || how)
from refunded_closed where how = 'with a stamp before the expiry';
select is(pg_temp.close(n, 'by expire_deposit'), 'true', 'the request is closed, ' || how)
from refunded_closed order by n;
select is(pg_temp.apply(pg_temp.new_event(), 'charge.refunded', null,
    case when how like 'with a %' then pg_temp.stamped_charge(n) else pg_temp.charge(n) end),
  'ignored', 'a refund ' || how || ' finds no payment')
from refunded_closed where how like '% after the expiry' order by n;
select is(pg_temp.apply(pg_temp.new_event(), 'checkout.session.completed', null,
    pg_temp.session(n)), 'applied', how || ', the payment then applies')
from refunded_closed order by n;
select is(
  format('%s %s %s', pg_temp.status(n), (pg_temp.row_of(n) ->> 'paid_at') is not null,
    (pg_temp.row_of(n) ->> 'refunded_at') is not null),
  'refunded t t', how || ', it is refunded')
from refunded_closed order by n;
select is((select count(*)::int from public.outbound_events), 0, 'and nothing was announced');

-- ---------------------------------------------------------------------------------------------
-- The run log: stripe-connect-payouts
-- ---------------------------------------------------------------------------------------------

delete from public.demo_runs;
delete from public.stripe_events;
create temp table logged as
select pg_temp.make('pending', 'a', '0', tests.inquiry('a1')) as first,
  pg_temp.make('pending') as expires, pg_temp.make('pending') as fails,
  pg_temp.make('released') as fails_payout, pg_temp.make('released') as cancels,
  pg_temp.make('paid') as refunds, pg_temp.make('released') as refunded_late;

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
  (8, 'payout.canceled', 'acct_fixtureA', pg_temp.payout(l.cancels), 'applied'),
  (9, 'charge.refunded', null,
   pg_temp.charge(l.refunds, '{"amount_refunded": 100, "refunded": false}'), 'ignored'),
  (10, 'charge.refunded', null, pg_temp.charge(l.refunds), 'applied'),
  (11, 'charge.refunded', null, pg_temp.charge(l.refunded_late), 'applied'),
  (12, 'payout.failed', 'acct_fixtureA', pg_temp.payout(l.refunded_late), 'applied'),
  (13, 'checkout.session.completed', null, pg_temp.session(l.expires), 'applied'),
  (14, 'charge.refunded', null, pg_temp.charge(l.expires), 'applied')
) v(step, type, account, object, expected);

select is(pg_temp.apply('evt_fixture_story' || step, type, account, object), expected,
  'step ' || step || ' of the story is ' || expected)
from (select * from story order by step) s;
-- The payout of the first one, once released.
select is(pg_temp.call('a_manager', pg_temp.release((select first from logged))), '1',
  'the first deposit of the story is released');
select is(pg_temp.payout_event('payout.paid', (select first from logged)), 'applied',
  'and the payout arrives');
select is(pg_temp.payout_event('payout.failed', (select first from logged)), 'applied',
  'and is returned');

select results_eq(
  $$ select input, output, result from public.demo_runs
     where skill = 'stripe-connect-payouts' order by id $$,
  $$ values
    ('checkout.session.completed, 150.00 EUR', 'refused: event does not match the deposit',
     'error'),
    ('checkout.session.completed, 150.00 EUR', 'deposit marked paid; payout held', 'ok'),
    ('checkout.session.expired, 150.00 EUR', 'ignored: event out of order', 'ok'),
    ('checkout.session.expired, 150.00 EUR', 'checkout expired; deposit closed', 'ok'),
    ('checkout.session.async_payment_failed, 150.00 EUR', 'payment failed; deposit closed',
     'ok'),
    ('payout.failed, 135.00 EUR', 'payout failed; deposit held again', 'ok'),
    ('payout.canceled, 135.00 EUR', 'payout failed; deposit held again', 'ok'),
    ('charge.refunded, 150.00 EUR', 'deposit refunded; nothing to pay out', 'ok'),
    ('charge.refunded, 150.00 EUR', 'refund recorded after release; no further payout', 'ok'),
    ('payout.failed, 135.00 EUR', 'deposit refunded; nothing to pay out', 'ok'),
    ('checkout.session.completed, 150.00 EUR',
     'payment arrived after the request was closed; refund due', 'ok'),
    ('charge.refunded, 150.00 EUR', 'deposit refunded; nothing to pay out', 'ok'),
    ('payout.paid, 135.00 EUR', 'payout sent to the subcontractor', 'ok'),
    ('payout.failed, 135.00 EUR', 'payout returned; deposit held again', 'ok') $$,
  'applied, refused and late events are one run each, with type and amount only');
select is_empty(
  $$ select 1 from public.demo_runs
     where skill = 'stripe-connect-payouts'
       and input || ' ' || output
         ~ '(evt|cs|ch|pi|po|acct)_|[0-9a-f]{8}-[0-9a-f]{4}|@|Robin|Sample|R\*|Alder|Secret' $$,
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
  ('stripe_account_id', 'acct_fixtureOther'),
  ('requested_by', tests.uid('a_admin')::text),
  ('created_at', '2000-01-01')
) v(col, value);
update public.deposits set status = 'expired' where id = pg_temp.dep((select n from fixed));
select is(pg_temp.status((select n from fixed)), 'expired', 'the status does change');
select is(
  (select updated_at from public.deposits where id = pg_temp.dep((select n from fixed))),
  now(), 'and updated_at is maintained');

-- ---------------------------------------------------------------------------------------------
-- Delivery of the outbound events: a claim is a lease of 60 seconds
-- ---------------------------------------------------------------------------------------------

delete from public.outbound_events;

create function pg_temp.outbound(n int) returns uuid language sql as $$
  select ('eeeeeeee-8888-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

-- Events 1 to 80 wait, 1 the oldest. Older still: a delivered one, a failed one, and three that
-- have had five attempts, claimed never, 10 seconds ago and 61 seconds ago.
insert into public.outbound_events (id, company_id, type, payload, created_at)
select pg_temp.outbound(n), tests.company('a'), 'deposit.paid', '{}',
  now() - (100 - n) * interval '1 minute'
from generate_series(1, 80) n;
insert into public.outbound_events
  (id, company_id, type, payload, status, attempts, claimed_at, created_at)
select pg_temp.outbound(v.n), tests.company('a'), 'deposit.paid', '{}', v.status, v.attempts,
  now() - v.claimed::interval, now() - interval '1 day'
from (values (901, 'delivered', 1, null), (902, 'failed', 5, null), (903, 'pending', 5, null),
  (904, 'pending', 5, '10 seconds'), (905, 'pending', 5, '61 seconds'))
  v(n, status, attempts, claimed);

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

-- Makes the claim of an event this old.
create function pg_temp.claimed_ago(n int, age interval) returns void language sql as $$
  update public.outbound_events set claimed_at = now() - age where id = pg_temp.outbound(n)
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
select is(
  (select count(*)::int from public.outbound_events
   where claimed_at = now() and created_at > now() - interval '2 hours'), 3,
  'and the three carry the time of the claim');
select is(pg_temp.event_state(4), 'pending 0 - -', 'the next one is left as it was');
select is(pg_temp.event_state(n), 'failed 5 - -',
  'a claim marks an event failed that has had five attempts and no result: ' || n)
from unnest(array[903, 905]) n;
select is(pg_temp.event_state(904), 'pending 5 - -',
  'but not while its fifth delivery still has its time');

select is(pg_temp.claimed('3'), '4,5,6', 'a second claim skips what was just claimed');
select pg_temp.claimed_ago(1, '59 seconds');
select is(pg_temp.claimed('3'), '7,8,9', 'still after 59 seconds');
select pg_temp.claimed_ago(1, '61 seconds');
select is(pg_temp.claimed('1'), '1', 'after 61 seconds it is claimed again');
select is(pg_temp.event_state(1), 'pending 2 - -', 'as a second attempt');

select is(pg_temp.claimed(), pg_temp.numbers(10, 19), 'ten by default');
select is(pg_temp.claimed('1000'), pg_temp.numbers(20, 69), 'fifty at most');
select is(pg_temp.claimed(v.asked), v.gives, 'one when asked for ' || v.asked)
from (values ('0', '70'), ('-5', '71')) v(asked, gives);
select is(pg_temp.claimed('null'), pg_temp.numbers(72, 80), 'ten for null, as far as they go');
select is(pg_temp.claimed(), '', 'and then nothing');

-- Finishing
select is(pg_temp.finish(6, true, 'ignored'), 'true', 'a delivery is finished');
select is(pg_temp.event_state(6), 'delivered 1 now -',
  'the event is delivered, with the time and no error');
select is(pg_temp.finish(6, d), 'false', 'a delivered event is not finished again')
from unnest(array[true, false]) d;
select is(pg_temp.finish(51, false, repeat('x', 500)), 'true', 'a failed attempt is finished');
select is(pg_temp.event_state(51), 'pending 1 - 300',
  'the event waits, with the error cut at 300 characters');
select is(pg_temp.claimed(), '', 'and is not claimed again before its time');
select pg_temp.claimed_ago(51, '61 seconds');
select is(pg_temp.claimed(), '51', 'and is afterwards');
select is(pg_temp.finish(51, false), 'true', 'a failed attempt without an error');
select is(pg_temp.event_state(51), 'pending 2 - -', 'clears the last one');
select is(pg_temp.finish(904, true), 'true', 'a late fifth delivery is still recorded');
select is(pg_temp.finish(902, true), 'false', 'a failed event is not finished');
select is(pg_temp.finish(999, true), 'false', 'an unknown event gives false');

-- Five failed attempts
delete from public.outbound_events;
insert into public.outbound_events (id, company_id, type, payload)
values (pg_temp.outbound(1), tests.company('a'), 'deposit.paid', '{}');
create function pg_temp.attempt_and_fail() returns text language plpgsql as $$
declare
  claimed text;
  finished text;
begin
  update public.outbound_events set claimed_at = claimed_at - interval '61 seconds';
  claimed := pg_temp.claimed('1');
  finished := pg_temp.finish(1, false, 'connection refused');
  return concat_ws(' ', claimed, finished, pg_temp.event_state(1));
end $$;
select is(pg_temp.attempt_and_fail(),
  format('1 true %s %s - 18', case when n < 5 then 'pending' else 'failed' end, n),
  'failed attempt ' || n)
from generate_series(1, 5) n;
update public.outbound_events set claimed_at = claimed_at - interval '61 seconds';
select is(pg_temp.claimed(), '', 'a failed event is not claimed again');

-- ---------------------------------------------------------------------------------------------
-- A job with a deposit stays
-- ---------------------------------------------------------------------------------------------

create function pg_temp.delete_job(job uuid) returns text language sql as $$
  select format('delete from public.jobs where id = %L returning id', job)
$$;

-- So that deleting a job cannot take its requests out of the count of the day.
delete from public.deposits;
select is(pg_temp.request_and_close(20), 20, 'a company uses up its requests on one job');
select is(pg_temp.call('a_manager', pg_temp.delete_job(tests.job('a_open'))),
  '23503 job has a deposit', 'and cannot delete that job');
select is(pg_temp.call('a_manager', pg_temp.request(tests.job('a_tech1'))),
  'P0003 daily deposit limit reached', 'so the count stays');

delete from public.deposits;
create temp table kept as
select s::text as status, pg_temp.make(s::text) as n
from unnest(enum_range(null::public.deposit_status)) s;
alter table kept add column job uuid;
update kept set job = pg_temp.job_of(kept.n);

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
select is((select count(*)::int from public.deposits), 8, 'every deposit is still there');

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

delete from private.connected_accounts;

create function pg_temp.set_account(sub text, account text) returns text language sql as $$
  select format('select public.set_subcontractor_account(%L, %L)', pg_temp.sub(sub), account)
$$;

create function pg_temp.accounts() returns text language sql as $$
  select coalesce(string_agg(right(subcontractor_id::text, 1) || '=' || stripe_account_id, ' '
    order by stripe_account_id), '')
  from private.connected_accounts
$$;

select is(pg_temp.server_value(pg_temp.set_account('b2', v.account)), '23514',
  v.what || ' is refused as an account id')
from (values ('another kind of id', 'cus_abc'), ('an id with a dash', 'acct_a-b'),
  ('an empty id', ''), ('no id', null)) v(what, account);
select matches(pg_temp.server_value(pg_temp.set_account('b2', 'acct_' || repeat('a', 251))),
  '^23514', 'an account id over 255 characters is refused');
select is(pg_temp.server_value(pg_temp.set_account('b2', 'acct_fixtureB')), '23505',
  'the account of another subcontractor is refused');
select is(pg_temp.accounts(), '', 'nothing refused is kept');
select is(pg_temp.server_value(pg_temp.set_account('b2', 'acct_fixtureB2')), 'true',
  'the service role stores a connected account');
select is(
  (select stripe_account_id from public.subcontractors where id = pg_temp.sub('b2')),
  'acct_fixtureB2', 'on that subcontractor');
select is(pg_temp.accounts(), '2=acct_fixtureB2', 'and where a reset leaves it');
select is(pg_temp.server_value(pg_temp.set_account('b2', 'acct_fixtureB3')), 'true',
  'another account replaces it');
select is(pg_temp.accounts(), '2=acct_fixtureB3', 'in both places');
select is(pg_temp.server_value(pg_temp.set_account('b9', 'acct_fixtureB9')), 'false',
  'an unknown subcontractor gives false');
select is(pg_temp.accounts(), '2=acct_fixtureB3', 'and keeps nothing');

-- ---------------------------------------------------------------------------------------------
-- Connected accounts across reset_demo, and events of deposits that a reset removed
-- ---------------------------------------------------------------------------------------------

delete from private.connected_accounts;
select is(pg_temp.server_value('select public.reset_demo() ->> ''companies'''), '2',
  'the demo is reset');
select is(pg_temp.server_value(
    'select public.set_subcontractor_account(''11111111-6666-4000-8000-000000000001'',
       ''acct_fixtureSeeded'')'), 'true', 'an account is set for a seeded subcontractor');

-- The seeded manager of Fixwell requests a deposit on its finished job.
create function pg_temp.seeded_request() returns text language plpgsql as $$
declare
  result text;
begin
  perform set_config('request.jwt.claims', '{"sub": "11111111-0000-4000-8000-000000000002",
    "role": "authenticated"}', true);
  set local role authenticated;
  begin
    result := public.request_deposit('11111111-2222-4000-8000-000000000003',
      '11111111-6666-4000-8000-000000000001', 15000);
  exception when others then
    result := sqlstate || ' ' || sqlerrm;
  end;
  perform tests.logout();
  return result;
end $$;

create temp table before_reset as select pg_temp.seeded_request() as id;
select matches((select id from before_reset), '^[0-9a-f-]{36}$', 'and a deposit requested');
-- The session that the server made for it, still open at Stripe.
create temp table old_session as
select jsonb_build_object('id', 'cs_test_fixtureOld', 'payment_status', 'paid',
  'amount_total', 15000, 'currency', 'eur', 'payment_intent', 'pi_fixtureOld',
  'client_reference_id', id, 'metadata', jsonb_build_object('deposit_id', id)) as object
from before_reset;

select is(pg_temp.server_value('select public.reset_demo() ->> ''companies'''), '2',
  'the demo is reset again');
select results_eq(
  $$ select id::text, stripe_account_id from public.subcontractors
     where stripe_account_id is not null $$,
  $$ values ('11111111-6666-4000-8000-000000000001', 'acct_fixtureSeeded') $$,
  'the seeded subcontractor has its account back, and no other has one');
select is(pg_temp.accounts(), '1=acct_fixtureSeeded', 'the reset left the accounts alone');
create temp table after_reset as select pg_temp.seeded_request() as id;
select matches((select id from after_reset), '^[0-9a-f-]{36}$',
  'a deposit can be requested right after a reset');
select is(pg_temp.apply('evt_fixture_oldsession', 'checkout.session.completed', null,
    (select object from old_session)), 'ignored',
  'the session of a deposit that is gone pays nothing');
select results_eq(
  $$ select status::text, stripe_checkout_session_id, stripe_account_id from public.deposits $$,
  $$ values ('pending', null::text, 'acct_fixtureSeeded') $$,
  'the new deposit on the same job still waits');
select is((select count(*)::int from public.outbound_events), 0, 'and nothing is announced');

select * from finish();
rollback;
