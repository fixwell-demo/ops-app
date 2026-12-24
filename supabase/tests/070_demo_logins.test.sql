-- Demo accounts share a published password: whoever is signed in to one must not be able to
-- change how the next visitor signs in. Accounts without the flag are not affected.
begin;
select plan(28);

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, phone,
  raw_app_meta_data, raw_user_meta_data
)
select '00000000-0000-0000-0000-000000000000', v.id::uuid, 'authenticated', 'authenticated',
  v.email, 'original-hash', v.phone, v.app::jsonb, '{"nickname": "original"}'
from (values
  ('dddddddd-0000-4000-8000-000000000001', 'shared.demo@example.com', '15550100001',
   '{"provider": "email", "providers": ["email"], "demo": true}'),
  ('dddddddd-0000-4000-8000-000000000002', 'own.account@example.com', '15550100002',
   '{"provider": "email", "providers": ["email"]}')
) v(id, email, phone, app);

create function pg_temp.account(kind text) returns uuid language sql as $$
  select ('dddddddd-0000-4000-8000-00000000000' || case kind when 'demo' then 1 else 2 end)::uuid
$$;

create function pg_temp.value_of(kind text, col text) returns jsonb language sql as $$
  select to_jsonb(u) -> col from auth.users u where u.id = pg_temp.account(kind)
$$;

create temporary table guarded (col text);
insert into guarded values
  ('encrypted_password'), ('email'), ('email_change'), ('email_change_token_new'),
  ('email_change_token_current'), ('email_change_confirm_status'), ('phone'),
  ('phone_change'), ('phone_change_token'), ('raw_user_meta_data'), ('raw_app_meta_data');

create temporary table original as
select kind, col, pg_temp.value_of(kind, col) as value
from guarded, unnest(array['demo', 'own']) kind;

-- One statement that tries to change every guarded column of both accounts.
select lives_ok(
  $$ update auth.users set
       encrypted_password = 'changed-hash',
       email = 'changed.' || email,
       email_change = 'next.' || email,
       email_change_token_new = 'token-new-' || id,
       email_change_token_current = 'token-current-' || id,
       email_change_confirm_status = 1,
       phone = phone || '9',
       phone_change = '15550100099',
       phone_change_token = 'phone-token',
       raw_user_meta_data = '{"nickname": "changed"}',
       raw_app_meta_data = '{"provider": "email"}',
       last_sign_in_at = '2030-01-01'
     where id in (pg_temp.account('demo'), pg_temp.account('own')) $$,
  'an update of a demo account is accepted rather than refused');

select is(pg_temp.value_of('demo', o.col), o.value, 'a demo account keeps its ' || o.col)
from original o where o.kind = 'demo';
select isnt(pg_temp.value_of('own', o.col), o.value,
  'an account without the demo flag can change its ' || o.col)
from original o where o.kind = 'own';

select is(
  (select last_sign_in_at from auth.users where id = pg_temp.account('demo')),
  '2030-01-01'::timestamptz, 'the sign-in time of a demo account is still recorded');

-- Dropping the flag first is not a way around the guard.
update auth.users set raw_app_meta_data = '{}' where id = pg_temp.account('demo');
update auth.users set encrypted_password = 'second-try' where id = pg_temp.account('demo');
select is(
  pg_temp.value_of('demo', 'encrypted_password'), '"original-hash"'::jsonb,
  'the demo flag cannot be removed and the password changed afterwards');

select ok(
  coalesce(not has_function_privilege(r, to_regprocedure('private.keep_demo_login()'),
    'execute'), false),
  'the role ' || r || ' cannot execute the demo guard')
from unnest(array['anon', 'authenticated']) r;

delete from auth.users where id = pg_temp.account('demo');
select is(
  (select count(*)::int from auth.users where id = pg_temp.account('demo')),
  0, 'a demo account can still be deleted, as a reset of the demo data does');

select * from finish();
rollback;
