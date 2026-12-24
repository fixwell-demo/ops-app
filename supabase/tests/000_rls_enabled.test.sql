begin;
select plan(1);
select is_empty(
  $$ select schemaname || '.' || tablename from pg_tables
     where schemaname = 'public' and not rowsecurity $$,
  'every table in schema public has row-level security enabled'
);
select * from finish();
rollback;
