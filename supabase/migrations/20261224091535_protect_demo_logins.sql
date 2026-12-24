-- The demo accounts share a published password, and the auth API lets every signed-in user
-- change their own password, email, phone and metadata. For accounts marked "demo" in the app
-- metadata (which only the server can write) those values stay as they are.
--
-- The old values are restored silently instead of raising: the auth service also updates these
-- rows while signing someone in (sign-in time, token bookkeeping), and that must not fail.
-- It applies to every caller, the auth admin API included. Changing a demo account means
-- deleting it and inserting it again.
--
-- Rollback (migrations are forward only). The trigger goes with its function; dropping it on
-- its own would need ownership of auth.users:
--   drop function private.keep_demo_login() cascade;

create function private.keep_demo_login()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- password
  new.encrypted_password := old.encrypted_password;
  -- email, including a change that is waiting for confirmation
  new.email := old.email;
  new.email_change := old.email_change;
  new.email_change_token_new := old.email_change_token_new;
  new.email_change_token_current := old.email_change_token_current;
  new.email_change_confirm_status := old.email_change_confirm_status;
  -- phone, likewise
  new.phone := old.phone;
  new.phone_change := old.phone_change;
  new.phone_change_token := old.phone_change_token;
  -- metadata, the demo mark itself included
  new.raw_user_meta_data := old.raw_user_meta_data;
  new.raw_app_meta_data := old.raw_app_meta_data;
  return new;
end
$$;

revoke all on function private.keep_demo_login() from public, anon, authenticated;

create trigger users_keep_demo_login
  before update on auth.users
  for each row when (old.raw_app_meta_data @> '{"demo": true}')
  execute function private.keep_demo_login();
