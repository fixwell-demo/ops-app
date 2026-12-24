-- The other half of protect_demo_logins: the auth API also writes to auth.identities (a phone
-- change sent to PUT /auth/v1/user leaves a "phone" row there, with the attempted number), and
-- whoever signs in to a demo account next can read it. A demo account gains, changes and loses
-- no identity.
--
-- The write is skipped silently instead of raising, for the same reason as on auth.users:
-- nothing the auth service does while signing someone in may fail.
--
-- It applies to every caller, so a demo account is created in this order: the user without the
-- "demo" mark, its identity, then the mark. Deleting the user still deletes its identities: the
-- cascade runs when the user row is already gone, so there is no mark left to find.
--
-- Rollback (migrations are forward only). The trigger goes with its function; dropping it on
-- its own would need ownership of auth.identities:
--   drop function private.keep_demo_identities() cascade;

create function private.keep_demo_identities()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Both owners, so that an identity cannot be moved to or away from a demo account.
  if exists (
    select 1 from auth.users u
    where u.id in (old.user_id, new.user_id)
      and u.raw_app_meta_data @> '{"demo": true}'
  ) then
    return null;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end
$$;

revoke all on function private.keep_demo_identities() from public, anon, authenticated;

create trigger identities_keep_demo_login
  before insert or update or delete on auth.identities
  for each row execute function private.keep_demo_identities();
