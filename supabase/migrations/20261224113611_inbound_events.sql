-- Inbound events: the delivery log of the signed webhook and its idempotency key. One event id
-- becomes at most one inquiry, however often it is delivered.
--
-- Rollback (migrations are forward only). The log goes with its table, after which a redelivered
-- event creates its inquiry again; the inquiries already created stay:
--   drop function public.ingest_inquiry_event(text, uuid, text, text, jsonb, jsonb);
--   drop table public.inbound_events;

create table public.inbound_events (
  -- The event id of the sender, stable across its retries.
  id uuid primary key,
  company_id uuid not null references public.companies (id) on delete cascade,
  type text not null check (char_length(type) between 1 and 100),
  source text not null check (char_length(source) between 1 and 100),
  inquiry_id uuid,
  received_at timestamptz not null default now(),
  -- Masked by the caller: it describes a delivery without repeating personal details.
  summary jsonb not null
    check (jsonb_typeof(summary) = 'object' and octet_length(summary::text) < 1024),
  -- The company is part of the key, so an event cannot point into another tenant. Deleting the
  -- inquiry keeps the event, so that a late retry does not bring the inquiry back.
  foreign key (company_id, inquiry_id) references public.inquiries (company_id, id)
    on delete set null (inquiry_id)
);

create index inbound_events_company_id_received_at_idx
  on public.inbound_events (company_id, received_at desc);
create index inbound_events_company_id_inquiry_id_idx
  on public.inbound_events (company_id, inquiry_id);

-- Nobody writes through the API, the service role included: rows come from the function below.
revoke all on table public.inbound_events from public, anon, authenticated, service_role;
grant select on table public.inbound_events to authenticated, service_role;

alter table public.inbound_events enable row level security;

create policy "Office staff can read inbound events of their company"
  on public.inbound_events for select to authenticated
  using (
    company_id in (select private.company_ids_with_role(
      array['admin', 'manager', 'dispatcher']::public.member_role[]))
  );

-- Records the event and creates its inquiry in one transaction. A repeated event id returns the
-- inquiry of the first delivery (null if it has been deleted since) and writes nothing. An id
-- already recorded for another company raises 23505, so no company learns another's ids.
--
-- It is in public because the API (PostgREST RPC) only reaches exposed schemas. It is security
-- definer, so execute is the gate: the service role only, which needs no right to write the log.
--
-- Concurrent deliveries of one event: the second insert of the id waits until the first
-- transaction ends. If that committed, nothing is inserted and the next statement, with a new
-- snapshot under read committed, reads the linked inquiry; if it rolled back, the second call
-- goes on as the first. Under repeatable read or serializable the second call fails with 40001
-- instead, and the sender retries.
create function public.ingest_inquiry_event(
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
  new_inquiry_id uuid;
begin
  select c.id into target_company_id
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

  return query select new_inquiry_id, false;
end
$$;

revoke all on function public.ingest_inquiry_event(text, uuid, text, text, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.ingest_inquiry_event(text, uuid, text, text, jsonb, jsonb)
  to service_role;
