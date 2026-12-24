-- Approval queue for replies to customers. Every reply starts as a draft that waits for a person.
-- It is decided once, pending to approved or rejected, and an approved text is queued in outbox.
-- The demo sends no email. Draft text is untrusted: it is stored as it is and never interpreted.
-- Two changes to public.inquiries, a table of an earlier migration, are at the end: addresses
-- must be a single address, and an inquiry with a decided draft cannot be deleted through the API.
--
-- Rollback (migrations are forward only). The drafts, the decisions and the outbox go with their
-- tables. First run the "create function public.ingest_inquiry_event" statement of
-- 20261224113611_inbound_events.sql as "create or replace function", so that ingestion stops
-- writing drafts, then:
--   alter table public.inquiries drop constraint inquiries_customer_email_shape;
--   drop policy "Admins and managers can delete undecided inquiries"
--     on public.inquiries;
--   create policy "Admins and managers can delete inquiries of their company"
--     on public.inquiries for delete to authenticated
--     using (company_id in (select private.company_ids_with_role(
--       array['admin', 'manager']::public.member_role[])));
--   drop trigger inquiries_keep_decided on public.inquiries;
--   drop function private.keep_decided_inquiry(), private.inquiry_has_decision(uuid);
--   drop function public.decide_reply_draft(uuid, public.draft_status, text, text, text);
--   drop table public.outbox, public.reply_drafts;
--   drop function private.create_reply_draft(uuid, uuid, public.draft_origin, text, uuid),
--     private.sample_reply(public.service_type, text, text),
--     private.keep_reply_draft_history();
--   drop type public.draft_status, public.draft_origin;

create type public.draft_status as enum ('pending', 'approved', 'rejected');
create type public.draft_origin as enum ('fixture', 'ai_desk');

create table public.reply_drafts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  inquiry_id uuid not null,
  -- The id of the item in the other service, when the draft came from one.
  external_id uuid unique,
  origin public.draft_origin not null,
  -- As drafted, never changed. What was approved is in final_body.
  body text not null check (char_length(body) between 1 and 5000),
  status public.draft_status not null default 'pending',
  -- The AI desk accepts at most 4000 characters.
  final_body text check (char_length(final_body) between 1 and 4000),
  decision_note text check (char_length(decision_note) between 1 and 1000),
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  -- Target of the outbox foreign key that includes the company.
  unique (company_id, id),
  foreign key (company_id, inquiry_id) references public.inquiries (company_id, id)
    on delete cascade,
  -- A decision outlives the membership of whoever made it: only the reference is cleared.
  foreign key (company_id, decided_by) references public.memberships (company_id, user_id)
    on delete set null (decided_by),
  check ((status = 'pending') = (decided_at is null)),
  check ((status = 'approved') = (final_body is not null)),
  check (status <> 'rejected' or decision_note is not null),
  check (status <> 'pending' or decision_note is null)
);

create index reply_drafts_company_id_status_created_at_idx
  on public.reply_drafts (company_id, status, created_at);
create index reply_drafts_company_id_inquiry_id_idx
  on public.reply_drafts (company_id, inquiry_id);
create index reply_drafts_company_id_decided_by_idx
  on public.reply_drafts (company_id, decided_by);
create unique index reply_drafts_one_pending_per_inquiry_idx
  on public.reply_drafts (inquiry_id) where status = 'pending';

create table public.outbox (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  draft_id uuid not null unique,
  -- One address: a list, a display name or a line break would add recipients or headers.
  to_email text not null check (char_length(to_email) between 1 and 320)
    constraint outbox_to_email_shape
      check (to_email ~ '^[^@[:space:][:cntrl:],;<>"()]+@[^@[:space:][:cntrl:],;<>"()]+$'),
  body text not null check (char_length(body) between 1 and 4000),
  status text not null default 'queued' check (status in ('queued')),
  created_at timestamptz not null default now(),
  foreign key (company_id, draft_id) references public.reply_drafts (company_id, id)
    on delete cascade
);

create index outbox_company_id_created_at_idx on public.outbox (company_id, created_at desc);

-- Holds for every caller, the owner and the security definer functions included: what was
-- drafted is never rewritten, a decision never changes, and a draft goes only with its parent.
create function private.keep_reply_draft_history()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  decision text[] := array['status', 'final_body', 'decision_note', 'decided_by', 'decided_at'];
begin
  if tg_op = 'DELETE' then
    -- A cascade removes the parent first. With both parents still there, this is a delete of the
    -- draft itself.
    if exists (select 1 from public.inquiries i where i.id = old.inquiry_id)
      and exists (select 1 from public.companies c where c.id = old.company_id)
    then
      raise exception 'a draft is removed only with its inquiry' using errcode = '23514';
    end if;
    return old;
  end if;

  -- The foreign key clears decided_by when the member is removed. Only that, and only then.
  if old.decided_by is not null and new.decided_by is null
    and to_jsonb(new) - 'decided_by' = to_jsonb(old) - 'decided_by'
    and not exists (
      select 1 from public.memberships m
      where m.company_id = old.company_id and m.user_id = old.decided_by
    )
  then
    return new;
  end if;

  if old.status <> 'pending' then
    raise exception 'draft is already decided' using errcode = '23514';
  end if;
  -- Compared as a whole row minus the decision, so that a column added later is protected too.
  if to_jsonb(new) - decision is distinct from to_jsonb(old) - decision then
    raise exception 'a draft cannot be rewritten' using errcode = '23514';
  end if;
  return new;
end
$$;

create trigger reply_drafts_keep_history
  before update or delete on public.reply_drafts
  for each row execute function private.keep_reply_draft_history();

-- The only write path for a decision and for the outbox. It is security definer so that no API
-- role needs a write grant on either table, which means row-level security does not apply in here:
-- the function itself answers only an admin or manager of the draft's company. Anyone else gets
-- null, exactly as for a draft that does not exist.
create function public.decide_reply_draft(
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
  end if;

  return p_decision;
end
$$;

-- The one way to create a draft. Only server-side database functions call it: no API role may.
create function private.create_reply_draft(
  p_company_id uuid,
  p_inquiry_id uuid,
  p_origin public.draft_origin,
  p_body text,
  p_external_id uuid default null
)
returns uuid
language sql
security definer
set search_path = ''
as $$
  insert into public.reply_drafts (company_id, inquiry_id, origin, body, external_id)
  values (p_company_id, p_inquiry_id, p_origin, p_body, p_external_id)
  returning id
$$;

-- The sample draft of an inquiry, one template per service. The customer's name is untrusted
-- input and both names can be long: angle brackets are dropped and both are cut short.
create function private.sample_reply(
  p_service public.service_type,
  p_customer_name text,
  p_company_name text
)
returns text
language sql
immutable
security definer
set search_path = ''
as $$
  select format(
    E'Hello %s,\n\nThank you for your %s request. This is our standard first reply: the office '
      || E'will call you to agree a visit time.\n\n%s\n\nKind regards,\n%s',
    coalesce(left(substring(translate(p_customer_name, '<>', '') from '\S+'), 80), 'there'),
    case p_service
      when 'plumbing' then 'plumbing'
      when 'electrical' then 'electrical'
      when 'cleaning' then 'cleaning'
      when 'appliance_repair' then 'appliance repair'
      else 'general maintenance'
    end,
    case p_service
      when 'plumbing' then 'If water is leaking, please close the supply until the visit.'
      when 'electrical' then 'Please do not use the affected sockets or fittings until then.'
      when 'cleaning' then 'It helps if you can tell us the rough size of the space.'
      when 'appliance_repair' then 'Please have the make and model of the appliance to hand.'
      else 'We may ask for a few more details about the work.'
    end,
    left(translate(p_company_name, '<>', ''), 120))
$$;

-- Ingestion as before, plus one step: the inquiry of a new event gets a pending sample draft in
-- the same transaction. A duplicate event returns before that step.
create or replace function public.ingest_inquiry_event(
  p_company_slug text,
  p_event_id uuid,
  p_type text,
  p_source text,
  p_inquiry jsonb,
  p_summary jsonb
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
    return;
  end if;

  -- The casts and the table's checks are the last validation. An error here also undoes the
  -- event, so the same id can be delivered again.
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

  return query select new_inquiry_id, false;
end
$$;

-- Grants

-- Nobody writes either table through the API, the service role included: rows come from the
-- functions above.
revoke all on table public.reply_drafts, public.outbox
  from public, anon, authenticated, service_role;
grant select on table public.reply_drafts, public.outbox to authenticated, service_role;

revoke all on function
  private.keep_reply_draft_history(),
  private.create_reply_draft(uuid, uuid, public.draft_origin, text, uuid),
  private.sample_reply(public.service_type, text, text)
  from public, anon, authenticated;

-- A decision is made by a signed-in person, so not even the service role may call this.
revoke all on function public.decide_reply_draft(uuid, public.draft_status, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.decide_reply_draft(uuid, public.draft_status, text, text, text)
  to authenticated;

-- "create or replace" keeps the grants of the replaced function; stated again all the same.
revoke all on function public.ingest_inquiry_event(text, uuid, text, text, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.ingest_inquiry_event(text, uuid, text, text, jsonb, jsonb)
  to service_role;

-- Policies

alter table public.reply_drafts enable row level security;
alter table public.outbox enable row level security;

create policy "Office staff can read reply drafts of their company"
  on public.reply_drafts for select to authenticated
  using (
    company_id in (select private.company_ids_with_role(
      array['admin', 'manager', 'dispatcher']::public.member_role[]))
  );

create policy "Admins and managers can read the outbox of their company"
  on public.outbox for select to authenticated
  using (
    company_id in (select private.company_ids_with_role(
      array['admin', 'manager']::public.member_role[]))
  );

-- Changes to public.inquiries (20261224085807_tenancy.sql)

-- The same shape as in the outbox, so that an address that cannot be queued is not stored. The
-- webhook and the app already accept single addresses only.
alter table public.inquiries
  add constraint inquiries_customer_email_shape
  check (customer_email ~ '^[^@[:space:][:cntrl:],;<>"()]+@[^@[:space:][:cntrl:],;<>"()]+$');

-- A decision is a record. Deleting its inquiry would take the draft and the outbox row with it,
-- so such an inquiry stays: the delete finds no row. The owner, and the cascade from a company,
-- are not bound by this.
create function private.inquiry_has_decision(p_inquiry_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  -- Through the inquiry, for the company column that the drafts index starts with.
  select exists (
    select 1
    from public.inquiries i
    join public.reply_drafts d on d.company_id = i.company_id and d.inquiry_id = i.id
    where i.id = p_inquiry_id and d.status <> 'pending'
  )
$$;

revoke all on function private.inquiry_has_decision(uuid) from public, anon, authenticated;
grant execute on function private.inquiry_has_decision(uuid) to authenticated;

drop policy "Admins and managers can delete inquiries of their company" on public.inquiries;
create policy "Admins and managers can delete undecided inquiries"
  on public.inquiries for delete to authenticated
  using (
    company_id in (select private.company_ids_with_role(
      array['admin', 'manager']::public.member_role[]))
    and not private.inquiry_has_decision(id)
  );

-- The policy alone leaves two ways through: the service role bypasses row-level security, and a
-- delete that waits for an approval in flight still judges the policy by what it saw before it
-- waited. This trigger runs once the row is locked, with that decision visible, and skips the row.
create function private.keep_decided_inquiry()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- "role" is the API role of the request, also inside this function; for the owner it is "none".
  -- With the company gone this is its cascade, which must not be stopped halfway.
  if current_setting('role') in ('anon', 'authenticated', 'service_role')
    and private.inquiry_has_decision(old.id)
    and exists (select 1 from public.companies c where c.id = old.company_id)
  then
    return null;
  end if;
  return old;
end
$$;

revoke all on function private.keep_decided_inquiry() from public, anon, authenticated;

create trigger inquiries_keep_decided
  before delete on public.inquiries
  for each row execute function private.keep_decided_inquiry();
