-- The identities of a demo account are shown to whoever signs in to it next: no visitor may
-- add, change or remove one. Accounts without the flag are not affected.
begin;
select plan(17);

create function pg_temp.account(kind text) returns uuid language sql as $$
  select ('dddddddd-0000-4000-8000-00000000000' || case kind when 'demo' then 1 else 2 end)::uuid
$$;

create function pg_temp.identities_of(kind text) returns jsonb language sql as $$
  select coalesce(jsonb_agg(to_jsonb(i) order by i.provider), '[]')
  from auth.identities i where i.user_id = pg_temp.account(kind)
$$;

create function pg_temp.providers_of(kind text) returns text[] language sql as $$
  select array(select i.provider from auth.identities i
               where i.user_id = pg_temp.account(kind) order by 1)
$$;

create function pg_temp.add_identity(kind text, provider text) returns void language sql as $$
  insert into auth.identities (provider_id, user_id, provider, identity_data, updated_at)
  values (kind || '-' || provider, pg_temp.account(kind), provider,
          jsonb_build_object('sub', pg_temp.account(kind)), '2000-01-01')
$$;

-- In the order the seed uses: the user, its identity and only then the demo flag.
create function pg_temp.create_account(kind text) returns void language plpgsql as $$
begin
  insert into auth.users (instance_id, id, aud, role, email, raw_app_meta_data)
  values ('00000000-0000-0000-0000-000000000000', pg_temp.account(kind), 'authenticated',
          'authenticated', kind || '.identity@example.com', '{"provider": "email"}');
  perform pg_temp.add_identity(kind, 'email');
  if kind = 'demo' then
    update auth.users set raw_app_meta_data = raw_app_meta_data || '{"demo": true}'
    where id = pg_temp.account(kind);
  end if;
end $$;

select pg_temp.create_account(kind) from unnest(array['demo', 'own']) kind;

create temporary table original as select pg_temp.identities_of('demo') as demo;

-- Gaining one.
select lives_ok(
  $$ select pg_temp.add_identity(kind, 'phone') from unnest(array['demo', 'own']) kind $$,
  'adding an identity to a demo account is accepted rather than refused');
select is(pg_temp.providers_of('demo'), array['email'], 'a demo account gains no identity');
select is(pg_temp.providers_of('own'), array['email', 'phone'],
  'an account without the demo flag can gain an identity');

-- Changing one.
select lives_ok(
  $$ update auth.identities set
       identity_data = '{"phone": "15550100099"}',
       last_sign_in_at = '2030-01-01',
       updated_at = '2030-01-01'
     where user_id in (pg_temp.account('demo'), pg_temp.account('own')) $$,
  'an update of a demo identity is accepted rather than refused');
select is(pg_temp.identities_of('demo'), (select demo from original),
  'the identity of a demo account is left as it was');
select is(
  (select count(*)::int from auth.identities
   where user_id = pg_temp.account('own') and last_sign_in_at = '2030-01-01'),
  2, 'the identities of an account without the demo flag can change');

-- Moving one, which is gaining for one account and losing for the other.
update auth.identities set user_id = pg_temp.account('demo')
where user_id = pg_temp.account('own') and provider = 'phone';
select is(pg_temp.providers_of('demo'), array['email'],
  'an identity cannot be moved to a demo account');
select is(pg_temp.providers_of('own'), array['email', 'phone'],
  'an identity that could not be moved stays with its account');
update auth.identities set user_id = pg_temp.account('own'), provider = 'moved'
where user_id = pg_temp.account('demo');
select is(pg_temp.identities_of('demo'), (select demo from original),
  'an identity cannot be moved away from a demo account');

-- Losing one.
select lives_ok(
  $$ delete from auth.identities
     where user_id in (pg_temp.account('demo'), pg_temp.account('own')) $$,
  'deleting a demo identity is accepted rather than refused');
select is(pg_temp.identities_of('demo'), (select demo from original),
  'a demo account loses no identity');
select is(pg_temp.providers_of('own'), array[]::text[],
  'an account without the demo flag can lose its identities');

select ok(
  coalesce(not has_function_privilege(r, to_regprocedure('private.keep_demo_identities()'),
    'execute'), false),
  'the role ' || r || ' cannot execute the demo identity guard')
from unnest(array['anon', 'authenticated']) r;

-- What a reset of the demo data does: delete the account, then create it again.
delete from auth.users where id = pg_temp.account('demo');
select is(pg_temp.providers_of('demo'), array[]::text[],
  'deleting a demo account deletes its identities with it');
select pg_temp.create_account('demo');
select is(pg_temp.providers_of('demo'), array['email'],
  'a deleted demo account can be created again with its identity');

select is(
  (select count(*)::int from auth.users u
   where u.raw_app_meta_data @> '{"demo": true}'
     and u.id::text ~ '^(11111111|22222222)-'
     and array(select i.provider from auth.identities i where i.user_id = u.id) = array['email']),
  10, 'every seeded demo account has its email identity');

select * from finish();
rollback;
