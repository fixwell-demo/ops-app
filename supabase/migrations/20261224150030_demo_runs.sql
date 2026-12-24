-- The run log: what each demonstrated feature did, readable by anyone. Every text in it is
-- composed here, from enums, counts, lengths, sizes and masked names, so it repeats nothing
-- that a person typed. No API role can write it, and writing it never fails the work it
-- describes.
--
-- Rollback (migrations are forward only):
--   drop trigger inquiries_log_staff on public.inquiries;
--   drop trigger jobs_log_from_inquiry on public.jobs;
--   drop trigger jobs_log_insert on public.jobs;
--   drop trigger jobs_log_update on public.jobs;
--   drop trigger jobs_log_delete on public.jobs;
--   drop trigger job_files_log on public.job_files;
--   drop function private.log_staff_inquiries(), private.log_jobs_from_inquiry(),
--     private.log_job_changes(), private.log_job_files();
--   drop function public.run_isolation_check(), private.run_isolation_check(),
--     public.demo_runs_for(text);
--   drop function private.log_isolation_result(uuid, public.member_role, jsonb),
--     private.other_company_ids();
--   drop role isolation_probe;
--   drop function public.ingest_inquiry_event(text, uuid, text, text, jsonb, jsonb, integer);
-- Then run the "create or replace function" statement of public.ingest_inquiry_event
-- (20261224121203_reply_drafts.sql) and that of public.decide_reply_draft (the same file, as
-- "create or replace"), each with the grants that follow it there, and:
--   drop function private.log_demo_run(text, text, text, integer, text),
--     private.mask_name(text), private.role_label(public.member_role);
--   drop table public.demo_runs, private.isolation_checks;

create table public.demo_runs (
  id bigint generated always as identity primary key,
  skill text not null check (skill ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  at timestamptz not null default now(),
  input text not null check (char_length(input) <= 500),
  output text not null check (char_length(output) <= 500),
  duration_ms integer not null check (duration_ms >= 0),
  result text not null check (result in ('ok', 'error'))
);

create index demo_runs_skill_at_idx on public.demo_runs (skill, at desc);

-- Read through demo_runs_for, written by log_demo_run.
revoke all on table public.demo_runs from public, anon, authenticated, service_role;
grant select on table public.demo_runs to service_role;

alter table public.demo_runs enable row level security;

-- There is no grant to go with it: it states that the table itself shows a user nothing.
create policy "Nobody reads the run log through the table"
  on public.demo_runs for select to authenticated
  using (false);

-- When each company last logged an isolation check: it logs one a minute at most.
create table private.isolation_checks (
  company_id uuid primary key references public.companies (id) on delete cascade,
  checked_at timestamptz not null
);

revoke all on table private.isolation_checks from public, anon, authenticated, service_role;
alter table private.isolation_checks enable row level security;

-- Helpers

-- The first letters of the first two words: "Avery Pemberton" is "A*** P***". Only an ASCII
-- letter shows; a word that starts with anything else is "***". A name is whatever a visitor
-- typed, so little of it may get through: two letters, and no digit, punctuation or other script.
create function private.mask_name(p_name text)
returns text
language sql
immutable
security definer
set search_path = ''
as $$
  select coalesce(string_agg(
    case when w.word ~ '^[A-Za-z]' then upper(left(w.word, 1)) || '***' else '***' end,
    ' ' order by w.n), '***')
  from (
    select s.word, s.n
    from regexp_split_to_table(p_name, '\s+') with ordinality as s(word, n)
    where s.word <> ''
    order by s.n
    limit 2
  ) w
$$;

create function private.role_label(p_role public.member_role)
returns text
language sql
immutable
security definer
set search_path = ''
as $$
  select case p_role
    when 'admin' then 'an admin'
    when 'manager' then 'a manager'
    when 'dispatcher' then 'a dispatcher'
    when 'technician' then 'a technician'
    else 'a member'
  end
$$;

-- The one way into the log. It takes 20 runs of a skill a minute at most, so that one busy
-- script cannot turn over the whole log of a feature at once, and keeps the newest 200. A run
-- over the limit is left out without a word. Runs still being committed are not seen, so
-- writers at the same moment can go over by their number. A null duration means the time the
-- statement has taken so far; none is over 10 minutes.
--
-- It never raises: a run that cannot be written is lost, and the only trace of that is a
-- warning in the server log. So a gap in the public log does not mean nothing happened, and a
-- broken log shows only there.
create function private.log_demo_run(
  p_skill text,
  p_input text,
  p_output text,
  p_duration_ms integer,
  p_result text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Set while the demo data is being filled or reset.
  if current_setting('fixwell.skip_run_log', true) = 'on' then
    return;
  end if;

  if (
    select count(*) from public.demo_runs d
    where d.skill = p_skill and d.at > now() - interval '60 seconds'
  ) >= 20 then
    return;
  end if;

  insert into public.demo_runs (skill, input, output, duration_ms, result)
  values (
    p_skill,
    left(p_input, 500),
    left(p_output, 500),
    least(greatest(coalesce(p_duration_ms,
      floor(extract(epoch from clock_timestamp() - statement_timestamp()) * 1000)::integer), 0),
      600000),
    p_result);

  -- One statement: the 201st newest run and all older ones. The array is built once, so the
  -- log is not read again for each row. Rows that another transaction is removing are skipped,
  -- so that no business write waits for another one here. The lock is taken on the rows picked
  -- for removal alone: next to "offset" it would take the skipped ones too.
  delete from public.demo_runs d
  where d.id = any (array(
    select x.id
    from public.demo_runs x
    where x.skill = p_skill
      and (x.at, x.id) <= (
        select o.at, o.id from public.demo_runs o
        where o.skill = p_skill
        order by o.at desc, o.id desc
        offset 200 limit 1)
    for update skip locked));
exception when others then
  raise warning 'run of % not logged (sqlstate %)', p_skill, sqlstate;
end
$$;

-- The only read path: the newest 50 runs of one skill. Anything that is not the slug of a
-- logged skill matches no row.
create function public.demo_runs_for(p_skill text)
returns table (at timestamptz, input text, output text, duration_ms integer, result text)
language sql
stable
security definer
set search_path = ''
as $$
  select d.at, d.input, d.output, d.duration_ms, d.result
  from public.demo_runs d
  where d.skill = p_skill
  order by d.at desc, d.id desc
  limit 50
$$;

-- Webhook ingestion (supabase-edge-functions). As before, plus the run and an optional last
-- argument for the time the caller measured. A new argument is a new signature: the old
-- function goes, or a call with six arguments would match both.
drop function public.ingest_inquiry_event(text, uuid, text, text, jsonb, jsonb);

create function public.ingest_inquiry_event(
  p_company_slug text,
  p_event_id uuid,
  p_type text,
  p_source text,
  p_inquiry jsonb,
  p_summary jsonb,
  p_duration_ms integer default null
)
returns table (inquiry_id uuid, duplicate boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_company_id uuid;
  target_company_name text;
  new_inquiry_id uuid;
  path_before text := coalesce(current_setting('fixwell.inquiry_path', true), '');
  run_input text;
begin
  select c.id, c.name into target_company_id, target_company_name
  from public.companies c
  where c.slug = p_company_slug;

  if not found then
    raise exception 'unknown company' using errcode = 'P0002';
  end if;

  -- The event goes in first: its primary key is what concurrent deliveries queue on.
  insert into public.inbound_events (id, company_id, type, source, summary)
  values (p_event_id, target_company_id, p_type, p_source, p_summary)
  on conflict (id) do nothing;

  if not found then
    return query
      select e.inquiry_id, true
      from public.inbound_events e
      where e.id = p_event_id and e.company_id = target_company_id;
    if not found then
      raise exception 'event id belongs to another company' using errcode = '23505';
    end if;

    -- The run describes the stored inquiry: the payload of a repeat is not checked.
    select format('inquiry.created from %s (%s)',
        private.mask_name(i.customer_name), i.service_type)
      into run_input
    from public.inbound_events e
    join public.inquiries i on i.company_id = e.company_id and i.id = e.inquiry_id
    where e.id = p_event_id;

    perform private.log_demo_run('supabase-edge-functions',
      coalesce(run_input, 'inquiry.created from ***'),
      'duplicate: returned the stored inquiry', p_duration_ms, 'ok');
    return;
  end if;

  -- The casts and the table's checks are the last validation. An error here also undoes the
  -- event, so the same id can be delivered again.
  -- The setting tells the trigger on inquiries that this insert is not one through the form.
  perform set_config('fixwell.inquiry_path', 'webhook', true);
  insert into public.inquiries
    (company_id, source, service_type, customer_name, customer_email, customer_phone, message)
  values
    (target_company_id,
     (p_inquiry ->> 'source')::public.inquiry_source,
     (p_inquiry ->> 'service_type')::public.service_type,
     p_inquiry ->> 'customer_name',
     p_inquiry ->> 'customer_email',
     p_inquiry ->> 'customer_phone',
     p_inquiry ->> 'message')
  returning id into new_inquiry_id;
  perform set_config('fixwell.inquiry_path', path_before, true);

  update public.inbound_events e
  set inquiry_id = new_inquiry_id
  where e.id = p_event_id;

  perform private.create_reply_draft(
    target_company_id,
    new_inquiry_id,
    'fixture',
    private.sample_reply(
      (p_inquiry ->> 'service_type')::public.service_type,
      p_inquiry ->> 'customer_name',
      target_company_name));

  perform private.log_demo_run('supabase-edge-functions',
    format('inquiry.created from %s (%s)',
      private.mask_name(p_inquiry ->> 'customer_name'),
      (p_inquiry ->> 'service_type')::public.service_type),
    'accepted: inquiry created with a sample draft', p_duration_ms, 'ok');

  return query select new_inquiry_id, false;
end
$$;

-- Decisions (human-approval-queue). As before, plus the run at the end.
create or replace function public.decide_reply_draft(
  p_draft_id uuid,
  p_decision public.draft_status,
  p_final_body text default null,
  p_decision_note text default null,
  -- The address the approver was shown. The app always sends it: without it, a change to the
  -- inquiry's address between reading the draft and approving it goes unnoticed.
  p_expected_to_email text default null
)
returns public.draft_status
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- Trimmed from both ends of the texts; trim() on its own removes only spaces.
  blank constant text := E' \t\n\r\f\x0B';
  note text := nullif(btrim(p_decision_note, blank), '');
  approved_body text;
  draft public.reply_drafts;
  inquiry public.inquiries;
  outcome text;
begin
  select d.* into draft
  from public.reply_drafts d
  where d.id = p_draft_id
    and d.company_id in (select private.company_ids_with_role(
      array['admin', 'manager']::public.member_role[]));

  if not found then
    return null;
  end if;

  -- The inquiry first and then the draft: deleting an inquiry locks them in this order, so the
  -- two cannot deadlock. A second decision waits here and then reads what the first one left.
  select i.* into inquiry
  from public.inquiries i
  where i.company_id = draft.company_id and i.id = draft.inquiry_id
  for update;

  select d.* into draft
  from public.reply_drafts d
  where d.id = p_draft_id
  for update;

  if not found then
    return null;
  end if;

  if draft.status <> 'pending' then
    raise exception 'draft is already decided' using errcode = '23514';
  end if;

  if p_decision = 'approved' then
    if inquiry.customer_email is null then
      raise exception 'inquiry has no email address' using errcode = '23514';
    end if;
    -- The inquiry is locked, so this is the address the reply is queued to.
    if p_expected_to_email is not null and p_expected_to_email <> inquiry.customer_email then
      raise exception 'recipient changed' using errcode = '23514';
    end if;
    approved_body := coalesce(nullif(btrim(p_final_body, blank), ''), draft.body);
  elsif p_decision = 'rejected' then
    if note is null then
      raise exception 'a rejection needs a note' using errcode = '23514';
    end if;
  else
    raise exception 'a draft can only be approved or rejected' using errcode = '22023';
  end if;

  update public.reply_drafts
  set status = p_decision,
    final_body = approved_body,
    decision_note = note,
    decided_by = (select auth.uid()),
    decided_at = now()
  where id = draft.id;

  if p_decision = 'approved' then
    insert into public.outbox (company_id, draft_id, to_email, body)
    values (draft.company_id, draft.id, inquiry.customer_email, approved_body);

    update public.inquiries
    set status = 'in_review'
    where id = inquiry.id and status = 'new';

    -- A browser sends line ends and surrounding space its own way: that is not an edit.
    select format('approved by %s, %s',
        private.role_label(m.role),
        case
          when btrim(replace(approved_body, E'\r', ''), blank)
            = btrim(replace(draft.body, E'\r', ''), blank) then 'as drafted'
          else 'edited'
        end)
      into outcome
    from public.memberships m
    where m.company_id = draft.company_id and m.user_id = (select auth.uid());
  else
    outcome := 'rejected with a note';
  end if;

  perform private.log_demo_run('human-approval-queue',
    format('draft for %s (%s), %s characters',
      private.mask_name(inquiry.customer_name), inquiry.service_type, char_length(draft.body)),
    outcome, null, 'ok');

  return p_decision;
end
$$;

-- The writes of the app are logged once a statement, from the rows it touched, so that one bulk
-- write is one run that says how many. They are triggers because the app and
-- create_job_from_inquiry write with the caller's rights, and no API role may call the log.
-- A statement fires its trigger even when it touches no row: that is not a run.

-- Inquiries (nextjs-supabase-app)
create function private.log_staff_inquiries()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  total bigint;
  service public.service_type;
begin
  -- ingest_inquiry_event sets this around its insert: that one is a run of the webhook.
  if current_setting('fixwell.inquiry_path', true) = 'webhook' then
    return null;
  end if;

  select count(*), min(n.service_type) into total, service from new_inquiries n;
  if total > 0 then
    perform private.log_demo_run('nextjs-supabase-app',
      case
        when total = 1 then format('new inquiry entered by staff (%s)', service)
        else format('%s inquiries entered by staff', total)
      end,
      'stored for the caller''s company', null, 'ok');
  end if;
  return null;
end
$$;

create trigger inquiries_log_staff
  after insert on public.inquiries
  referencing new table as new_inquiries
  for each statement execute function private.log_staff_inquiries();

-- Jobs made from an inquiry (nextjs-supabase-app)
create function private.log_jobs_from_inquiry()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  total bigint;
  service public.service_type;
begin
  select count(*), min(n.service_type) into total, service
  from new_jobs n
  where n.inquiry_id is not null;
  if total > 0 then
    perform private.log_demo_run('nextjs-supabase-app',
      case
        when total = 1 then format('job created from an inquiry (%s)', service)
        else format('%s jobs created from inquiries', total)
      end,
      'stored for the caller''s company', null, 'ok');
  end if;
  return null;
end
$$;

create trigger jobs_log_from_inquiry
  after insert on public.jobs
  referencing new table as new_jobs
  for each statement execute function private.log_jobs_from_inquiry();

-- Job changes (supabase-realtime): the operation and the status, never the job. The signal
-- itself is still sent for every row, by private.broadcast_job_change. A trigger with the rows
-- of its statement takes one event, so there are three.
create function private.log_job_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  total bigint;
  change text;
begin
  if tg_op = 'DELETE' then
    select count(*) into total from old_jobs;
    change := 'job DELETE';
  else
    select count(*) into total from new_jobs;
    if total = 1 and tg_op = 'INSERT' then
      select format('job INSERT, status %s', n.status) into change from new_jobs n;
    elsif total = 1 then
      select case
          when o.status is distinct from n.status
            then format('job UPDATE, status %s → %s', o.status, n.status)
          else format('job UPDATE, status %s', n.status)
        end
        into change
      from old_jobs o cross join new_jobs n;
    end if;
  end if;

  if total > 1 then
    change := format('%s jobs %s', total,
      case tg_op when 'INSERT' then 'inserted' when 'UPDATE' then 'updated' else 'deleted' end);
  end if;

  if total > 0 then
    perform private.log_demo_run('supabase-realtime', change,
      'signal sent on the company''s private channel', null, 'ok');
  end if;
  return null;
end
$$;

create trigger jobs_log_insert
  after insert on public.jobs
  referencing new table as new_jobs
  for each statement execute function private.log_job_changes();

create trigger jobs_log_update
  after update on public.jobs
  referencing old table as old_jobs new table as new_jobs
  for each statement execute function private.log_job_changes();

create trigger jobs_log_delete
  after delete on public.jobs
  referencing old table as old_jobs
  for each statement execute function private.log_job_changes();

-- Files (supabase-auth-storage): the type, the size and the role of who attached it, never the
-- name. It is logged when the row is written, which comes before the upload.
create function private.log_job_files()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  total bigint;
  attached text;
begin
  select count(*) into total from new_files;
  if total = 0 then
    return null;
  end if;

  if total = 1 then
    select format('%s, %s kB, attached by %s',
        n.content_type,
        ceil(n.size_bytes / 1000.0),
        private.role_label((
          select m.role from public.memberships m
          where m.company_id = n.company_id and m.user_id = n.uploaded_by)))
      into attached
    from new_files n;
  else
    attached := format('%s files registered', total);
  end if;

  perform private.log_demo_run('supabase-auth-storage', attached,
    'file registered; upload authorised for the private bucket', null, 'ok');
  return null;
end
$$;

-- A statement's trigger runs after those of its rows, job_files_limit included, so a refused
-- insert logs nothing.
create trigger job_files_log
  after insert on public.job_files
  referencing new table as new_files
  for each statement execute function private.log_job_files();

-- The isolation check (supabase-rls)
--
-- A signed-in manager or admin asks the database to read, under row-level security, their own
-- company's rows and every other company's, and to log what it saw. The log is public, so no
-- caller may supply the counts: whoever counts and whoever may write them have to be the same
-- code.
--
-- A function that runs as its caller can write only through something the caller may call, and
-- anyone signed in could call that with numbers of their own. A function that runs as its owner
-- is not bound by row-level security when the owner is postgres, and may not switch roles. So
-- the counting is owned by a role of its own, isolation_probe: a member of authenticated that
-- inherits its grants and policies and nothing else, cannot log in, and is granted to nobody.
-- Inside the function auth.uid() is still the caller, so each count sees what the same query by
-- the caller would see. Only that role may call the writer.

-- Roles belong to the cluster, not to the database: a rebuilt local database finds it there.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'isolation_probe') then
    create role isolation_probe nologin noinherit;
  end if;
end
$$;

grant authenticated to isolation_probe with inherit true, set false;

-- The companies the caller is not a member of. Their rows are what must stay unseen, and the
-- caller cannot read which companies exist. Ids only.
create function private.other_company_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select c.id
  from public.companies c
  where c.id not in (select private.my_company_ids())
$$;

-- The one writer of a check: text, window (one logged check a minute per company) and run.
-- isolation_probe alone may call it, and only run_isolation_check runs as that role.
create function private.log_isolation_result(
  p_company_id uuid,
  p_role public.member_role,
  p_counts jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  others bigint;
  asked_for text;
begin
  select count(*),
    case
      when count(*) = 1 then private.mask_name(min(c.name)) || '''s'
      else 'the other companies'''
    end
    into others, asked_for
  from public.companies c
  where c.id in (select private.other_company_ids());

  if others = 0 then
    raise exception 'there is no other company' using errcode = 'P0002';
  end if;

  -- The row of the company makes concurrent calls take turns.
  insert into private.isolation_checks as k (company_id, checked_at)
  values (p_company_id, now())
  on conflict (company_id) do update set checked_at = excluded.checked_at
  where k.checked_at <= excluded.checked_at - interval '60 seconds';

  -- Logged less than a minute ago: the caller is still answered, the log stays as it is.
  if not found then
    return;
  end if;

  perform private.log_demo_run('supabase-rls',
    format('%s of %s asks for %s inquiries, jobs and drafts',
      p_role,
      (select private.mask_name(c.name) from public.companies c where c.id = p_company_id),
      asked_for),
    format('%s rows, %s rows, %s rows; own rows: %s, %s, %s',
      p_counts #>> '{other,inquiries}',
      p_counts #>> '{other,jobs}',
      p_counts #>> '{other,drafts}',
      p_counts #>> '{own,inquiries}',
      p_counts #>> '{own,jobs}',
      p_counts #>> '{own,drafts}'),
    null,
    case
      when p_counts -> 'other' = '{"inquiries": 0, "jobs": 0, "drafts": 0}' then 'ok'
      else 'error'
    end);
end
$$;

-- The counting. Owned by isolation_probe (see above), so every read below is under row-level
-- security, although the function is security definer.
create function private.run_isolation_check()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_company_id uuid;
  caller_role public.member_role;
  others uuid[];
  counts jsonb;
begin
  -- The oldest membership, as the app picks it.
  select m.company_id, m.role into caller_company_id, caller_role
  from public.memberships m
  where m.user_id = (select auth.uid())
  order by m.created_at, m.company_id
  limit 1;

  if not coalesce(caller_role in ('admin', 'manager'), false) then
    raise exception 'only an admin or manager can run the check' using errcode = '42501';
  end if;

  others := array(select private.other_company_ids());

  -- One statement, so that the six counts are of the same moment.
  select jsonb_build_object(
    'own', jsonb_build_object(
      'inquiries',
        (select count(*) from public.inquiries i where i.company_id = caller_company_id),
      'jobs', (select count(*) from public.jobs j where j.company_id = caller_company_id),
      'drafts',
        (select count(*) from public.reply_drafts d where d.company_id = caller_company_id)),
    'other', jsonb_build_object(
      'inquiries', (select count(*) from public.inquiries i where i.company_id = any (others)),
      'jobs', (select count(*) from public.jobs j where j.company_id = any (others)),
      'drafts', (select count(*) from public.reply_drafts d where d.company_id = any (others))))
    into counts;

  perform private.log_isolation_result(caller_company_id, caller_role, counts);
  return counts;
end
$$;

-- What the API exposes. The caller passes nothing.
create function public.run_isolation_check()
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select private.run_isolation_check()
$$;

-- Grants of the check. They come before the change of owner, after which postgres no longer
-- holds the right to give them.
revoke all on function
  private.other_company_ids(),
  private.log_isolation_result(uuid, public.member_role, jsonb),
  private.run_isolation_check(),
  public.run_isolation_check()
  from public, anon, authenticated, service_role;
grant execute on function
  private.other_company_ids(),
  private.log_isolation_result(uuid, public.member_role, jsonb)
  to isolation_probe;
grant execute on function
  private.run_isolation_check(),
  public.run_isolation_check()
  to authenticated;

-- Handing a function over needs the right to act as the new owner, and that owner needs the
-- right to create in the schema. Both are taken back at once.
grant isolation_probe to postgres with set true, inherit false;
grant create on schema private to isolation_probe;
alter function private.run_isolation_check() owner to isolation_probe;
revoke create on schema private from isolation_probe;
revoke isolation_probe from postgres;

-- Grants

revoke all on function
  private.mask_name(text),
  private.role_label(public.member_role),
  private.log_demo_run(text, text, text, integer, text),
  private.log_staff_inquiries(),
  private.log_jobs_from_inquiry(),
  private.log_job_changes(),
  private.log_job_files()
  from public, anon, authenticated, service_role;

revoke all on function public.demo_runs_for(text)
  from public, anon, authenticated, service_role;
grant execute on function public.demo_runs_for(text) to anon, authenticated, service_role;

revoke all on function public.ingest_inquiry_event(text, uuid, text, text, jsonb, jsonb, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.ingest_inquiry_event(text, uuid, text, text, jsonb, jsonb, integer)
  to service_role;

-- A decision is made by a signed-in person, so not even the service role may call this.
revoke all on function public.decide_reply_draft(uuid, public.draft_status, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.decide_reply_draft(uuid, public.draft_status, text, text, text)
  to authenticated;
