-- What of the hosted database cannot be seen from outside. The rollout workflow runs it with
-- `db query --read-only`, which takes a single SELECT: a problem is cast to a number, so that
-- the query fails with the problem as its message.
with policies as (
  select coalesce(string_agg(cmd || ' ' || policyname, '; '), 'none') as found
  from pg_catalog.pg_policies
  where schemaname = 'realtime' and tablename = 'messages'
),
problem as (
  select case
    when not (select relrowsecurity from pg_catalog.pg_class
              where oid = 'realtime.messages'::regclass)
      then 'realtime.messages has row-level security off'
    -- Another policy there would add listeners, or let a client send.
    when found <> 'SELECT Office staff can receive the job changes of their company'
      then 'realtime.messages has other policies than this project''s: ' || found
    when (select public from storage.buckets where id = 'job-files') is distinct from false
      then 'the bucket job-files is missing or public'
  end as text
  from policies
)
select case when text is null then 'ok' else (text::integer)::text end as hosted_database
from problem
