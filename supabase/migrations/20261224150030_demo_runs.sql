-- The run log: what each demonstrated feature did, readable by anyone. Every text in it is
-- composed here, from enums, counts, lengths, sizes and masked names, so it repeats nothing
-- that a person typed. No API role can write it, and writing it never fails the work it
-- describes.
--
-- Rollback (migrations are forward only):
--   drop trigger inquiries_log_form on public.inquiries;
--   drop trigger jobs_log_from_inquiry on public.jobs;
--   drop trigger job_files_log on public.job_files;
--   drop function private.log_form_inquiry(), private.log_job_from_inquiry(),
--     private.log_job_file();
--   drop function public.log_isolation_check(jsonb, integer), public.demo_runs_for(text);
--   drop function public.ingest_inquiry_event(text, uuid, text, text, jsonb, jsonb, integer);
-- Then run the "create or replace function" statements of public.ingest_inquiry_event
-- (20261224121203_reply_drafts.sql), private.broadcast_job_change
-- (20261224105135_realtime_job_board.sql, as "create or replace") and public.decide_reply_draft
-- (20261224121203_reply_drafts.sql, likewise), each with the grants that follow it there, and:
--   drop function private.log_demo_run(text, text, text, integer, text),
--     private.mask_name(text), private.role_label(public.member_role),
--     private.valid_isolation_counts(jsonb);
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

-- When each company last logged an isolation check, for the one-a-minute rule.
create table private.isolation_checks (
  company_id uuid primary key references public.companies (id) on delete cascade,
  checked_at timestamptz not null
);

revoke all on table private.isolation_checks from public, anon, authenticated, service_role;
alter table private.isolation_checks enable row level security;

-- Helpers

-- The first letter of each of up to five words: "Avery Pemberton" is "A*** P***". A word
-- without a letter is left out, so no digit or punctuation of the input gets through.
create function private.mask_name(p_name text)
returns text
language sql
immutable
security definer
set search_path = ''
as $$
  select coalesce(string_agg(w.letter || '***', ' ' order by w.n), '***')
  from (
    select substring(s.word from '[[:alpha:]]') as letter, s.n
    from regexp_split_to_table(p_name, '\s+') with ordinality as s(word, n)
    where s.word ~ '[[:alpha:]]'
    order by s.n
    limit 5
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

-- The one way into the log. It keeps the newest 200 runs of each skill. A null duration means
-- the time the statement has taken so far.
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

  insert into public.demo_runs (skill, input, output, duration_ms, result)
  values (
    p_skill,
    left(p_input, 500),
    left(p_output, 500),
    greatest(coalesce(p_duration_ms,
      floor(extract(epoch from clock_timestamp() - statement_timestamp()) * 1000)::integer), 0),
    p_result);

  -- Rows that another transaction is removing are skipped, so that no business write waits
  -- for another one here. The inner query picks the rows before any is locked: a lock next to
  -- "offset" would take the skipped ones too.
  delete from public.demo_runs d
  where d.id in (
    select x.id
    from public.demo_runs x
    where x.id in (
      select o.id from public.demo_runs o
      where o.skill = p_skill
      order by o.at desc, o.id desc
      offset 200)
    for update skip locked);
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

-- Job changes (supabase-realtime). As before, plus the run: the operation and the status, never
-- the job.
create or replace function private.broadcast_job_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  job public.jobs;
  change text;
begin
  if tg_op = 'DELETE' then
    job := old;
    change := 'job DELETE';
  else
    job := new;
    change := format('job %s, status %s', tg_op, new.status);
    if tg_op = 'UPDATE' then
      if new.status is distinct from old.status then
        change := format('job UPDATE, status %s → %s', old.status, new.status);
      end if;
    end if;
  end if;

  perform realtime.send(
    jsonb_build_object(
      'job_id', job.id,
      'op', tg_op,
      'status', case when tg_op <> 'DELETE' then job.status end),
    'job_changed',
    'company:' || job.company_id || ':jobs',
    true);

  perform private.log_demo_run('supabase-realtime', change,
    'signal sent on the company''s private channel', null, 'ok');
  return null;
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

-- The app (nextjs-supabase-app): an inquiry through the form, and a job made from an inquiry.
-- Both are triggers because create_job_from_inquiry and the form write with the caller's
-- rights, and no API role may call the log.

create function private.log_form_inquiry()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- ingest_inquiry_event sets this around its insert: that one is a run of the webhook.
  if current_setting('fixwell.inquiry_path', true) is distinct from 'webhook' then
    perform private.log_demo_run('nextjs-supabase-app',
      format('new inquiry through the form (%s)', new.service_type),
      'stored for the caller''s company', null, 'ok');
  end if;
  return null;
end
$$;

create trigger inquiries_log_form
  after insert on public.inquiries
  for each row execute function private.log_form_inquiry();

create function private.log_job_from_inquiry()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.log_demo_run('nextjs-supabase-app',
    format('job created from an inquiry (%s)', new.service_type),
    'stored for the caller''s company', null, 'ok');
  return null;
end
$$;

create trigger jobs_log_from_inquiry
  after insert on public.jobs
  for each row when (new.inquiry_id is not null)
  execute function private.log_job_from_inquiry();

-- Files (supabase-auth-storage): the type, the size and the role of who attached it, never the
-- name. It is logged when the row is written, which comes before the upload.

create function private.log_job_file()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.log_demo_run('supabase-auth-storage',
    format('%s, %s kB, attached by %s',
      new.content_type,
      ceil(new.size_bytes / 1000.0),
      private.role_label((
        select m.role from public.memberships m
        where m.company_id = new.company_id and m.user_id = new.uploaded_by))),
    'stored in the private bucket; opened only through signed links', null, 'ok');
  return null;
end
$$;

-- After job_files_limit (triggers run in the order of their names), so a refused row logs
-- nothing either way.
create trigger job_files_log
  after insert on public.job_files
  for each row execute function private.log_job_file();

-- The isolation check (supabase-rls)

-- Exactly {"own": {...}, "other": {...}}, each with inquiries, jobs and drafts as whole numbers
-- from 0 to 99999.
create function private.valid_isolation_counts(p_counts jsonb)
returns boolean
language plpgsql
immutable
security definer
set search_path = ''
as $$
declare
  sides constant text[] := array['own', 'other'];
  items constant text[] := array['inquiries', 'jobs', 'drafts'];
  side text;
  item text;
begin
  -- One test per statement: each takes for granted what the one before it found.
  if jsonb_typeof(p_counts) is distinct from 'object' then
    return false;
  end if;
  if not p_counts ?& sides or p_counts - sides <> '{}' then
    return false;
  end if;
  foreach side in array sides loop
    if jsonb_typeof(p_counts -> side) <> 'object' then
      return false;
    end if;
    if not (p_counts -> side) ?& items or (p_counts -> side) - items <> '{}' then
      return false;
    end if;
    foreach item in array items loop
      if jsonb_typeof(p_counts -> side -> item) <> 'number'
        or p_counts -> side ->> item !~ '^(0|[1-9][0-9]{0,4})$'
      then
        return false;
      end if;
    end loop;
  end loop;
  return true;
end
$$;

-- What a manager or admin saw when asking, under row-level security, for the rows of their own
-- company and of the other one. The caller counts; this function takes the six numbers and
-- writes the text, so a caller chooses numbers and nothing else. Once a minute per company
-- (P0005).
--
-- It is security definer because no API role may write the log: execute is for signed-in users,
-- and the function itself answers admins and managers only.
create function public.log_isolation_check(p_counts jsonb, p_duration_ms integer default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_company_id uuid;
  caller_company text;
  caller_role public.member_role;
  other_company text;
begin
  select m.company_id, c.name, m.role into caller_company_id, caller_company, caller_role
  from public.memberships m
  join public.companies c on c.id = m.company_id
  where m.user_id = (select auth.uid())
    and m.role = any (array['admin', 'manager']::public.member_role[])
  order by m.company_id
  limit 1;

  if not found then
    raise exception 'only an admin or manager can log a check' using errcode = '42501';
  end if;

  if not private.valid_isolation_counts(p_counts) or p_counts is null then
    raise exception 'counts have the wrong shape' using errcode = '22023';
  end if;

  select c.name into other_company
  from public.companies c
  where c.id not in (select private.my_company_ids())
  order by c.created_at, c.id
  limit 1;

  if not found then
    raise exception 'there is no other company' using errcode = 'P0002';
  end if;

  -- The row of the company makes concurrent calls take turns.
  insert into private.isolation_checks as k (company_id, checked_at)
  values (caller_company_id, now())
  on conflict (company_id) do update set checked_at = excluded.checked_at
  where k.checked_at <= excluded.checked_at - interval '60 seconds';

  if not found then
    raise exception 'this company ran a check less than a minute ago' using errcode = 'P0005';
  end if;

  perform private.log_demo_run('supabase-rls',
    format('%s of %s asks for %s''s inquiries, jobs and drafts',
      caller_role, private.mask_name(caller_company), private.mask_name(other_company)),
    format('%s rows, %s rows, %s rows; own rows: %s, %s, %s',
      p_counts #>> '{other,inquiries}',
      p_counts #>> '{other,jobs}',
      p_counts #>> '{other,drafts}',
      p_counts #>> '{own,inquiries}',
      p_counts #>> '{own,jobs}',
      p_counts #>> '{own,drafts}'),
    p_duration_ms,
    case
      when p_counts -> 'other' = '{"inquiries": 0, "jobs": 0, "drafts": 0}' then 'ok'
      else 'error'
    end);
end
$$;

-- Grants

revoke all on function
  private.mask_name(text),
  private.role_label(public.member_role),
  private.log_demo_run(text, text, text, integer, text),
  private.log_form_inquiry(),
  private.log_job_from_inquiry(),
  private.log_job_file(),
  private.valid_isolation_counts(jsonb),
  private.broadcast_job_change()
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

revoke all on function public.log_isolation_check(jsonb, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.log_isolation_check(jsonb, integer) to authenticated;
