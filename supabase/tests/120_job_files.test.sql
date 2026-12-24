-- Files of a job: public.job_files lists them, the private bucket job-files holds them under
-- '<company_id>/<job_id>/<file_id>.<ext>', and only who can see the job reaches either.
--
-- The Storage service runs its permission checks as the signed-in user: it inserts, selects or
-- deletes the row of storage.objects and, for an upload, rolls the probe back. The tests run the
-- same statements, with the two settings the service sets on its transaction.
begin;
select plan(784);
select tests.create_fixture();

-- The two settings: which operation of the service is running, and that it may delete.
create function pg_temp.operation(name text) returns void language sql as $$
  select set_config('storage.operation', name, true)
$$;
select pg_temp.operation('storage.object.upload');
select set_config('storage.allow_delete_query', 'true', true);

create function pg_temp.office(label text) returns boolean language sql as $$
  select coalesce(tests.role_of(label) in ('admin', 'manager', 'dispatcher'), false)
$$;

create function pg_temp.boss(label text) returns boolean language sql as $$
  select coalesce(tests.role_of(label) in ('admin', 'manager'), false)
$$;

create function pg_temp.people() returns setof text language sql as $$
  select tests.signed_in() union all select 'anon'
$$;

create function pg_temp.jobs() returns setof text language sql as $$
  select c || '_' || j from unnest(array['a', 'b']) c, unnest(array['tech1', 'tech2', 'open']) j
$$;

-- Office staff of the job's company, or the technician it is assigned to.
create function pg_temp.sees(label text, job text) returns boolean language sql as $$
  select coalesce(
    split_part(label, '_', 1) = split_part(job, '_', 1)
      and (pg_temp.office(label) or tests.role_of(label) = split_part(job, '_', 2)),
    false)
$$;

create function pg_temp.fid(n int) returns uuid language sql as $$
  select ('ffffffff-5555-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

create function pg_temp.path(job text, file uuid, ext text default 'png') returns text
language sql as $$
  select tests.company(split_part(job, '_', 1)) || '/' || tests.job(job) || '/' || file || '.' || ext
$$;

-- An insert into job_files; every column can be overridden to make it wrong.
create function pg_temp.row_sql(
  job text,
  file uuid,
  uploader text,
  path text default null,
  company text default null,
  type text default 'image/png',
  size int default 68,
  name text default 'photo.png'
) returns text language sql as $$
  select format(
    'insert into public.job_files (id, company_id, job_id, object_path, original_name,
       content_type, size_bytes, uploaded_by)
     values (%L, %L, %L, %L, %L, %L, %L, %L)',
    file, tests.company(coalesce(company, split_part(job, '_', 1))), tests.job(job),
    coalesce(path, pg_temp.path(job, file)), name, type, size, tests.uid(uploader))
$$;

create function pg_temp.add_row(job text, file uuid, uploader text) returns void
language plpgsql as $$
begin
  execute pg_temp.row_sql(job, file, uploader);
end $$;

-- An object as the service stores it.
create function pg_temp.object_sql(
  name text, owner text default null, bucket text default 'job-files'
) returns text language sql as $$
  select format(
    'insert into storage.objects (bucket_id, name, owner, owner_id, metadata, version)
     values (%L, %L, %L, %L, ''{"mimetype": "image/png"}'', %L)',
    bucket, name,
    case when owner is not null and owner <> 'anon' then tests.uid(owner) end,
    case when owner is not null and owner <> 'anon' then tests.uid(owner)::text end,
    gen_random_uuid())
$$;

create function pg_temp.store(name text, bucket text default 'job-files') returns void
language plpgsql as $$
begin
  execute pg_temp.object_sql(name, null, bucket);
end $$;

create function pg_temp.try_upload(label text, name text) returns text language sql as $$
  select tests.attempt(label, pg_temp.object_sql(name, label), 'storage.objects')
$$;

-- An upload by `label` to the path of a fresh row of their own, so that the row is not what
-- stands in the way. The row is removed again: a job takes ten.
create function pg_temp.upload_own(label text, job text) returns text language plpgsql as $$
declare
  file uuid := gen_random_uuid();
  uploader text := case when label = 'anon' then 'outsider' else label end;
  result text;
begin
  perform pg_temp.add_row(job, file, uploader);
  result := pg_temp.try_upload(label, pg_temp.path(job, file));
  delete from public.job_files where id = file;
  return result;
end $$;

-- How many rows `statement` touches as `label`, without keeping the change.
create function pg_temp.would_affect(label text, statement text) returns text
language plpgsql as $$
declare
  result text;
  n bigint;
begin
  if label = 'anon' then perform tests.login_anon(); else perform tests.login_as(label); end if;
  begin
    execute statement;
    get diagnostics n = row_count;
    raise exception using errcode = 'ZZ001', message = n::text;
  exception
    when sqlstate 'ZZ001' then result := sqlerrm;
    when others then result := 'error ' || sqlstate;
  end;
  perform tests.logout();
  return result;
end $$;

create function pg_temp.drop_row(file uuid) returns text language sql as $$
  select format('delete from public.job_files where id = %L', file)
$$;

create function pg_temp.drop_object(name text, bucket text default 'job-files') returns text
language sql as $$
  select format('delete from storage.objects where bucket_id = %L and name = %L', bucket, name)
$$;

-- P0004 is assert_failure to PL/pgSQL, which "when others" lets through: it is named here.
create function pg_temp.limit_attempt(label text, statement text) returns text
language plpgsql as $$
declare
  result text := 'accepted';
begin
  if label <> 'owner' then perform tests.login_as(label); end if;
  begin
    execute statement;
  exception
    when assert_failure then result := 'error ' || sqlstate;
    when others then result := 'error ' || sqlstate;
  end;
  if label <> 'owner' then perform tests.logout(); end if;
  return result;
end $$;

-- private.job_file_path

select is(
  (select row(p.company_id, p.job_id, p.file_id, p.ext)::text
   from private.job_file_path(pg_temp.path('a_tech1', pg_temp.fid(1), e)) p),
  row(tests.company('a'), tests.job('a_tech1'), pg_temp.fid(1), e)::text,
  'the path of a ' || e || ' file is taken apart into company, job, file and extension')
from unnest(array['jpg', 'png', 'webp', 'pdf']) e;

create function pg_temp.malformed() returns table (what text, name text) language sql as $$
  select v.what, v.name
  from (select pg_temp.path('a_tech1', pg_temp.fid(1)) as good,
          tests.company('a')::text as c, tests.job('a_tech1')::text as j,
          pg_temp.fid(1)::text as f) p,
  lateral (values
    ('a path that climbs out', '../x'),
    ('a path with two segments', p.c || '/' || p.f || '.png'),
    ('a path with four segments', p.c || '/' || p.j || '/x/' || p.f || '.png'),
    ('a company segment that is not a uuid', 'x/' || p.j || '/' || p.f || '.png'),
    ('a job segment that is not a uuid', p.c || '/x/' || p.f || '.png'),
    ('a job segment of dots', p.c || '/../' || p.f || '.png'),
    ('a file name that is not a uuid', p.c || '/' || p.j || '/photo.png'),
    ('an svg file', p.c || '/' || p.j || '/' || p.f || '.svg'),
    ('an html file', p.c || '/' || p.j || '/' || p.f || '.html'),
    ('a jpeg extension', p.c || '/' || p.j || '/' || p.f || '.jpeg'),
    ('a file without an extension', p.c || '/' || p.j || '/' || p.f),
    ('a double extension', p.good || '.svg'),
    ('an upper-case uuid', upper(p.c) || '/' || p.j || '/' || p.f || '.png'),
    ('an upper-case extension', p.c || '/' || p.j || '/' || p.f || '.PNG'),
    ('a leading slash', '/' || p.good),
    ('a trailing slash', p.good || '/'),
    ('a trailing new line', p.good || chr(10)),
    ('a doubled slash', p.c || '//' || p.j || '/' || p.f || '.png'),
    ('a folder', p.c || '/' || p.j),
    ('an empty name', ''),
    ('no name', null)
  ) v(what, name)
$$;

select is(
  (select count(*)::int from private.job_file_path(m.name)), 0,
  m.what || ' is not the path of a job file, and raises nothing')
from pg_temp.malformed() m;

-- The bucket

select results_eq(
  $$ select name, public, file_size_limit,
       (select array_agg(t order by t) from unnest(allowed_mime_types) t)
     from storage.buckets where id = 'job-files' $$,
  $$ values ('job-files', false, 5242880::bigint,
       array['application/pdf', 'image/jpeg', 'image/png', 'image/webp']) $$,
  'the bucket job-files is private, takes 5 MB a file and only the four types');

select is(
  (select array_agg(cmd || ' ' || roles::text order by cmd) from pg_policies
   where schemaname = 'storage' and tablename = 'objects'),
  array['DELETE {authenticated}', 'INSERT {authenticated}', 'SELECT {authenticated}'],
  'signed-in users have a read, a write and a delete policy on objects, and no update policy');

-- job_files: the table refuses what the path and the types do not allow

create function pg_temp.accepts(type text, ext text) returns text language plpgsql as $$
declare
  result text;
begin
  result := tests.attempt('a_dispatcher',
    pg_temp.row_sql('a_tech1', pg_temp.fid(900), 'a_dispatcher',
      path => pg_temp.path('a_tech1', pg_temp.fid(900), ext), type => type),
    'public.job_files');
  delete from public.job_files where id = pg_temp.fid(900);
  return result;
end $$;

select is(pg_temp.accepts(e.type, e.ext), 'changed', 'a ' || e.type || ' file is named .' || e.ext)
from (values ('image/jpeg', 'jpg'), ('image/png', 'png'), ('image/webp', 'webp'),
  ('application/pdf', 'pdf')) e(type, ext);

select is(
  tests.attempt('a_dispatcher',
    pg_temp.row_sql('a_tech1', pg_temp.fid(901), 'a_dispatcher', path => p.path),
    'public.job_files'),
  '23514 unchanged',
  'a row is refused when its path has ' || p.what)
from (values
  ('the segment of another company',
   tests.company('b') || '/' || tests.job('a_tech1') || '/' || pg_temp.fid(901) || '.png'),
  ('the segment of another job',
   tests.company('a') || '/' || tests.job('a_tech2') || '/' || pg_temp.fid(901) || '.png'),
  ('the id of another file', pg_temp.path('a_tech1', pg_temp.fid(902))),
  ('an extension that is not that of the type',
   pg_temp.path('a_tech1', pg_temp.fid(901), 'pdf')),
  ('an upper-case uuid', upper(pg_temp.path('a_tech1', pg_temp.fid(901)))),
  ('an upper-case company', upper(tests.company('a')::text) || '/' || tests.job('a_tech1')
    || '/' || pg_temp.fid(901) || '.png'),
  ('an extra segment',
   tests.company('a') || '/' || tests.job('a_tech1') || '/x/' || pg_temp.fid(901) || '.png'),
  ('a segment that climbs out', '../' || pg_temp.path('a_tech1', pg_temp.fid(901)))
) p(what, path);

select is(
  tests.attempt('a_dispatcher',
    pg_temp.row_sql('a_tech1', pg_temp.fid(901), 'a_dispatcher', type => v.type,
      size => v.size, name => v.name),
    'public.job_files'),
  '23514 unchanged',
  'a row is refused with ' || v.what)
from (values
  ('a type that is not allowed', 'image/svg+xml', 68, 'x.svg'),
  ('a size of nothing', 'image/png', 0, 'x.png'),
  ('a size over 5 MB', 'image/png', 5242881, 'x.png'),
  ('an empty name', 'image/png', 68, ''),
  ('a name of 201 characters', 'image/png', 68, repeat('x', 201))
) v(what, type, size, name);

select is(
  tests.attempt('a_dispatcher',
    pg_temp.row_sql('a_tech1', pg_temp.fid(901), 'a_dispatcher', size => 5242880,
      name => repeat('x', 200)),
    'public.job_files'),
  'changed', 'a file of exactly 5 MB with a name of 200 characters is taken');
delete from public.job_files;

-- job_files: who may add

select is(
  tests.attempt(w,
    pg_temp.row_sql(j, gen_random_uuid(), case when w = 'anon' then 'outsider' else w end),
    'public.job_files'),
  case when pg_temp.sees(w, j) then 'changed' else '42501 unchanged' end,
  tests.who(w) || case when pg_temp.sees(w, j) then ' can' else ' cannot' end
    || ' add a file to job ' || j)
from pg_temp.people() w, pg_temp.jobs() j;

delete from public.job_files;

select is(
  tests.attempt(w,
    pg_temp.row_sql(split_part(w, '_', 1) || '_tech1', gen_random_uuid(),
      split_part(w, '_', 1) || '_manager'),
    'public.job_files'),
  '42501 unchanged',
  tests.who(w) || ' cannot add a file in the name of someone else')
from unnest(array['a_admin', 'a_dispatcher', 'a_tech1', 'b_dispatcher']) w;

-- The job decides, and the composite foreign key ties the row's company to it.
select is(
  tests.attempt('a_admin',
    pg_temp.row_sql('a_tech1', pg_temp.fid(902), 'a_admin', company => 'b',
      path => tests.company('b') || '/' || tests.job('a_tech1') || '/' || pg_temp.fid(902)
        || '.png'),
    'public.job_files'),
  '23503 unchanged',
  'a file of a job of company A cannot be filed under company B');

-- A cancelled job takes no new file and keeps the ones it has.

select pg_temp.add_row('a_tech1', pg_temp.fid(1), 'a_dispatcher');
update public.jobs set status = 'cancelled' where id = tests.job('a_tech1');

select is(
  tests.attempt(w, pg_temp.row_sql('a_tech1', gen_random_uuid(), w), 'public.job_files'),
  '42501 unchanged',
  tests.who(w) || ' cannot add a file to a cancelled job')
from unnest(array['a_admin', 'a_manager', 'a_dispatcher', 'a_tech1']) w;
select is(
  tests.read_as(w, 'select id from public.job_files'),
  tests.ids(pg_temp.fid(1)),
  tests.who(w) || ' still reads the files of a cancelled job')
from unnest(array['a_admin', 'a_dispatcher', 'a_tech1']) w;

update public.jobs set status = 'done' where id = tests.job('a_tech1');
select is(
  tests.attempt(w, pg_temp.row_sql('a_tech1', gen_random_uuid(), w), 'public.job_files'),
  'changed', tests.who(w) || ' can still add a file to a job that is done')
from unnest(array['a_dispatcher', 'a_tech1']) w;

update public.jobs set status = 'assigned' where id = tests.job('a_tech1');
delete from public.job_files;

-- The files of the matrices below: 1 and 2 on the job of technician 1 (by them and by the
-- dispatcher), 3 and 4 on that of technician 2 (by them and by the manager), 5 and 6 on the open
-- job (by the admin and the dispatcher); 11 to 16 the same for company B.
create temporary table seeded (n int, job text, uploader text);
insert into seeded
select c.base + v.k, c.c || '_' || v.job, c.c || '_' || v.uploader
from (values ('a', 0), ('b', 10)) c(c, base)
cross join (values (1, 'tech1', 'tech1'), (2, 'tech1', 'dispatcher'), (3, 'tech2', 'tech2'),
  (4, 'tech2', 'manager'), (5, 'open', 'admin'), (6, 'open', 'dispatcher')) v(k, job, uploader);

select pg_temp.add_row(job, pg_temp.fid(n), uploader) from seeded;

-- job_files: who reads, changes and removes

select is(
  tests.read_as(w, 'select id from public.job_files'),
  case when w = 'anon' then 'error 42501' else
    (select array(select pg_temp.fid(s.n) from seeded s where pg_temp.sees(w, s.job)
                  order by 1)::text) end,
  tests.who(w) || ' reads the files of the jobs they can see, and no other')
from pg_temp.people() w;

select is(
  tests.attempt(w, $$ update public.job_files set original_name = 'renamed' $$,
    'public.job_files'),
  '42501 unchanged',
  tests.who(w) || ' cannot change a file')
from pg_temp.people() w;

-- Admin and manager of the company, or the uploader of a job that is not done.
create function pg_temp.may_remove(label text, job text, uploader text, done boolean)
returns boolean language sql as $$
  select coalesce(split_part(label, '_', 1) = split_part(job, '_', 1) and pg_temp.boss(label), false)
    or (label = uploader and pg_temp.sees(label, job) and not done)
$$;

select is(
  pg_temp.would_affect(w, pg_temp.drop_row(pg_temp.fid(s.n))),
  case when w = 'anon' then 'error 42501'
       when pg_temp.may_remove(w, s.job, s.uploader, false) then '1' else '0' end,
  tests.who(w) || case when pg_temp.may_remove(w, s.job, s.uploader, false)
    then ' can' else ' cannot' end || ' remove file ' || s.n || ' (job ' || s.job || ')')
from pg_temp.people() w, seeded s;

-- Without a WHERE clause the delete policy stands alone.
select is(
  pg_temp.would_affect(w, 'delete from public.job_files'),
  (select count(*)::text from seeded s where pg_temp.may_remove(w, s.job, s.uploader, false)),
  tests.who(w) || ' deleting every file removes only those they may')
from tests.signed_in() w;

-- No object is stored yet: the uploader can always take back such a row, whatever the job's
-- status, so that a failed upload never leaves a row that only a manager can remove.
update public.jobs set status = 'done' where id in (tests.job('a_tech1'), tests.job('a_open'));
select is(
  pg_temp.would_affect(w, pg_temp.drop_row(pg_temp.fid(s.n))),
  case when pg_temp.may_remove(w, s.job, s.uploader, false) then '1' else '0' end,
  tests.who(w) || case when pg_temp.may_remove(w, s.job, s.uploader, false)
    then ' can' else ' cannot' end
    || ' remove the unfinished file ' || s.n || ' of job ' || s.job || ', which is done')
from unnest(array['a_admin', 'a_manager', 'a_dispatcher', 'a_tech1']) w, seeded s
where s.n in (1, 2, 6);
update public.jobs set status = 'cancelled' where id = tests.job('a_tech1');
select is(
  pg_temp.would_affect('a_tech1', pg_temp.drop_row(pg_temp.fid(1))), '1',
  'the uploader removes their unfinished row from a cancelled job');
update public.jobs set status = 'assigned' where id = tests.job('a_tech1');
update public.jobs set status = 'scheduled' where id = tests.job('a_open');

-- A technician who is no longer on the job cannot reach what they uploaded.
update public.jobs set assigned_to = tests.uid('a_tech2') where id = tests.job('a_tech1');
select is(
  pg_temp.would_affect('a_tech1', 'delete from public.job_files'), '0',
  'a technician taken off a job cannot remove the file they added to it');
select is(
  tests.read_as('a_tech1', 'select id from public.job_files'), '{}',
  'a technician taken off a job no longer reads its files');
update public.jobs set assigned_to = tests.uid('a_tech1') where id = tests.job('a_tech1');

-- storage.objects: who reads

select pg_temp.store(pg_temp.path(job, pg_temp.fid(n))) from seeded;
-- Objects that no one may see, whoever put them there: the job under another company, and
-- names that are not the path of a job file.
select pg_temp.store(tests.company('b') || '/' || tests.job('a_tech1') || '/' || pg_temp.fid(800)
  || '.png');
select pg_temp.store(m.name) from pg_temp.malformed() m where m.name is not null;

select pg_temp.operation('storage.object.list');
select is(
  tests.read_as(w, $$ select name from storage.objects where bucket_id = 'job-files' $$),
  (select array(select pg_temp.path(s.job, pg_temp.fid(s.n)) from seeded s
                where pg_temp.sees(w, s.job) order by 1)::text),
  tests.who(w) || ' sees the objects of the jobs they can see, and no other')
from pg_temp.people() w;

-- storage.objects: no overwrite

select pg_temp.operation('storage.object.upload');

select is(
  tests.attempt(w,
    $$ update storage.objects set metadata = '{}' where bucket_id = 'job-files' $$,
    'storage.objects'),
  'unchanged',
  tests.who(w) || ' cannot change an object')
from pg_temp.people() w;

select is(
  tests.attempt(w,
    pg_temp.object_sql(pg_temp.path('a_tech1', pg_temp.fid(1)), w)
      || ' on conflict (bucket_id, name collate "C") where archived_at is null '
      || 'do update set metadata = ''{}''',
    'storage.objects'),
  '42501 unchanged',
  tests.who(w) || ' cannot overwrite an object')
from unnest(array['a_admin', 'a_dispatcher', 'a_tech1', 'a_tech2', 'b_manager', 'anon']) w;

-- A file and its object: the row cannot go while the object is stored.

select is(
  pg_temp.would_affect(w, pg_temp.drop_row(pg_temp.fid(1))), '0',
  tests.who(w) || ' cannot remove the row of a file whose object is still stored')
from unnest(array['a_admin', 'a_manager', 'a_tech1']) w;

-- storage.objects: who removes
-- With its object stored, the rules of the status apply again.

select pg_temp.operation('storage.object.delete_many');

select is(
  pg_temp.would_affect(w, pg_temp.drop_object(pg_temp.path(s.job, pg_temp.fid(s.n)))),
  case when pg_temp.may_remove(w, s.job, s.uploader, false) then '1' else '0' end,
  tests.who(w) || case when pg_temp.may_remove(w, s.job, s.uploader, false)
    then ' can' else ' cannot' end || ' remove the object of file ' || s.n)
from pg_temp.people() w, seeded s;

update public.jobs set status = 'done' where id = tests.job('a_tech1');
select is(
  pg_temp.would_affect(w, pg_temp.drop_object(pg_temp.path('a_tech1', pg_temp.fid(1)))),
  case when pg_temp.boss(w) then '1' else '0' end,
  tests.who(w) || ' and the object of technician 1 on a job that is done: '
    || case when pg_temp.boss(w) then 'removable' else 'kept' end)
from unnest(array['a_admin', 'a_manager', 'a_dispatcher', 'a_tech1']) w;
select is(
  pg_temp.would_affect(w, pg_temp.drop_row(pg_temp.fid(1))), '0',
  tests.who(w) || ' cannot remove the row of a stored file of a job that is done')
from unnest(array['a_admin', 'a_dispatcher', 'a_tech1']) w;
update public.jobs set status = 'assigned' where id = tests.job('a_tech1');

-- The object first, then the row.
select is(
  tests.effect('a_tech1', pg_temp.drop_object(pg_temp.path('a_tech1', pg_temp.fid(1))),
    format('select count(*)::text from storage.objects where name = %L',
      pg_temp.path('a_tech1', pg_temp.fid(1)))),
  '0', 'the uploader removes their object while the row is there');
select is(
  tests.effect('a_tech1', pg_temp.drop_row(pg_temp.fid(1)),
    format('select count(*)::text from public.job_files where id = %L', pg_temp.fid(1))),
  '0', 'and then the row');

-- An object whose row is gone, on a job that is still there, is for admins and managers.
delete from public.job_files where id = pg_temp.fid(2);
select is(
  pg_temp.would_affect(w, pg_temp.drop_object(pg_temp.path('a_tech1', pg_temp.fid(2)))),
  case when w in ('a_admin', 'a_manager') then '1' else '0' end,
  tests.who(w) || case when w in ('a_admin', 'a_manager') then ' can' else ' cannot' end
    || ' remove an object that has no row')
from pg_temp.people() w;

-- storage.objects: who uploads

select pg_temp.operation('storage.object.upload');

delete from public.job_files;
delete from storage.objects where bucket_id = 'job-files';

select is(
  pg_temp.upload_own(w, j),
  case when pg_temp.sees(w, j) then 'changed' else '42501 unchanged' end,
  tests.who(w) || case when pg_temp.sees(w, j) then ' can' else ' cannot' end
    || ' upload to job ' || j)
from pg_temp.people() w, pg_temp.jobs() j;

select is(
  pg_temp.try_upload(w, pg_temp.path('a_tech1', gen_random_uuid())),
  '42501 unchanged',
  tests.who(w) || ' cannot upload an object that has no row')
from unnest(array['a_admin', 'a_dispatcher', 'a_tech1']) w;

select pg_temp.add_row('a_tech1', pg_temp.fid(1), 'a_tech1');
select is(
  pg_temp.try_upload(w, pg_temp.path('a_tech1', pg_temp.fid(1))),
  '42501 unchanged',
  tests.who(w) || ' cannot upload to the row of someone else')
from unnest(array['a_admin', 'a_dispatcher', 'b_admin']) w;

select pg_temp.operation('storage.object.sign_upload_url');
select is(
  pg_temp.try_upload('a_tech1', pg_temp.path('a_tech1', pg_temp.fid(1))),
  '42501 unchanged',
  'no signed upload link can be made, which would let anyone holding it upload later');
select pg_temp.operation('storage.object.upload');

update public.jobs set status = 'cancelled' where id = tests.job('a_tech1');
select is(
  pg_temp.try_upload('a_tech1', pg_temp.path('a_tech1', pg_temp.fid(1))),
  '42501 unchanged', 'nothing is uploaded to a cancelled job');
update public.jobs set status = 'done' where id = tests.job('a_tech1');
select is(
  pg_temp.try_upload('a_tech1', pg_temp.path('a_tech1', pg_temp.fid(1))),
  'changed', 'a job that is done still takes the upload of a file');
update public.jobs set status = 'assigned' where id = tests.job('a_tech1');

select is(
  pg_temp.try_upload(w, m.name), '42501 unchanged',
  tests.who(w) || ' cannot upload to ' || m.what)
from pg_temp.malformed() m, unnest(array['a_admin', 'a_dispatcher', 'a_tech1']) w
where m.name is not null;

select is(
  pg_temp.try_upload(w, v.name), '42501 unchanged',
  tests.who(w) || ' cannot upload under ' || v.what)
from (values
  ('the company of someone else with a job of company A',
   tests.company('b') || '/' || tests.job('a_tech1') || '/' || pg_temp.fid(1) || '.png'),
  ('company A with a job of company B',
   tests.company('a') || '/' || tests.job('b_tech1') || '/' || pg_temp.fid(1) || '.png')
) v(what, name), unnest(array['a_admin', 'a_tech1', 'b_admin', 'b_tech1']) w;

-- storage.objects: the operations each policy answers. Anything else, and anything a later
-- version of the service adds, is refused. The path is that of the technician's own row.

create function pg_temp.upload_by(operation text, label text, name text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform pg_temp.operation(operation);
  -- Rolled back, so that each operation meets the same empty path.
  result := pg_temp.would_affect(label, pg_temp.object_sql(name, label));
  perform pg_temp.operation('storage.object.upload');
  return result;
end $$;

create function pg_temp.read_by(operation text, label text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform pg_temp.operation(operation);
  result := tests.read_as(label,
    'select count(*) from storage.objects where bucket_id = ''job-files''');
  perform pg_temp.operation('storage.object.upload');
  return result;
end $$;

-- Without a WHERE clause the delete policy stands alone, whatever the select policy shows.
create function pg_temp.delete_by(operation text, label text) returns text
language plpgsql as $$
declare
  result text;
begin
  perform pg_temp.operation(operation);
  result := pg_temp.would_affect(label, 'delete from storage.objects');
  perform pg_temp.operation('storage.object.upload');
  return result;
end $$;

-- The uploads above were kept.
delete from storage.objects where bucket_id = 'job-files';

select is(
  pg_temp.upload_by(o, 'a_tech1', pg_temp.path('a_tech1', pg_temp.fid(1))),
  'error 42501',
  'an object is not written by the operation "' || o || '"')
from unnest(array['storage.object.copy', 'storage.object.move', 'storage.object.upload_update',
  'storage.object.upload_signed', 'storage.tus.upload.create', 'storage.tus.upload.part',
  'storage.s3.upload', 'storage.s3.upload.complete_multipart', 'storage.s3.object.copy',
  'storage.object.added_later', '']) o;
select is(
  pg_temp.upload_by('storage.object.upload', 'a_tech1',
    pg_temp.path('a_tech1', pg_temp.fid(1))),
  '1', 'a standard upload writes it');

select pg_temp.store(pg_temp.path('a_tech1', pg_temp.fid(1)));

select is(
  pg_temp.read_by(o, 'a_tech1'), '{1}',
  'who sees the job reads its object by the operation ' || o)
from unnest(array['storage.object.get_authenticated', 'storage.object.sign',
  'storage.object.sign_many', 'storage.object.list', 'storage.object.list_v2',
  'storage.object.delete', 'storage.object.delete_many']) o;
select is(
  pg_temp.read_by(o, 'a_tech1'), '{0}',
  'no object is read by the operation "' || o || '"')
from unnest(array['storage.object.copy', 'storage.object.move', 'storage.object.upload',
  'storage.s3.object.get', 'storage.s3.object.list', 'storage.s3.object.copy',
  'storage.render.image_authenticated', 'storage.object.added_later', '']) o;

select is(
  pg_temp.delete_by(o, 'a_admin'), '1',
  'an object is removed by the operation ' || o)
from unnest(array['storage.object.delete', 'storage.object.delete_many']) o;
select is(
  pg_temp.delete_by(o, 'a_admin'), '0',
  'no object is removed by the operation "' || o || '"')
from unnest(array['storage.object.upload', 'storage.object.list', 'storage.object.move',
  'storage.s3.object.delete', 'storage.s3.object.delete_many',
  'storage.object.added_later', '']) o;

-- Another bucket is out of reach of these policies.

delete from public.job_files;
delete from storage.objects where bucket_id = 'job-files';
insert into storage.buckets (id, name) values ('other-bucket', 'other-bucket');
select pg_temp.add_row('a_tech1', pg_temp.fid(1), 'a_admin');
select pg_temp.store(pg_temp.path('a_tech1', pg_temp.fid(1)), 'other-bucket');

select pg_temp.operation('storage.object.list');
select is(
  tests.read_as(w, $$ select name from storage.objects where bucket_id = 'other-bucket' $$),
  '{}', tests.who(w) || ' sees nothing in another bucket')
from unnest(array['a_admin', 'a_tech1', 'anon']) w;
select pg_temp.operation('storage.object.delete_many');
select is(
  pg_temp.would_affect(w,
    pg_temp.drop_object(pg_temp.path('a_tech1', pg_temp.fid(1)), 'other-bucket')),
  '0', tests.who(w) || ' removes nothing from another bucket')
from unnest(array['a_admin', 'a_tech1', 'anon']) w;
select pg_temp.operation('storage.object.upload');
select is(
  tests.attempt(w,
    pg_temp.object_sql(pg_temp.path('a_tech1', pg_temp.fid(1), 'pdf'), w, 'other-bucket'),
    'storage.objects'),
  '42501 unchanged', tests.who(w) || ' cannot upload to another bucket')
from unnest(array['a_admin', 'a_tech1', 'anon']) w;

-- Ten files per job

delete from public.job_files;
select pg_temp.add_row('a_tech1', pg_temp.fid(n), 'a_manager') from generate_series(1, 9) n;

select is(
  pg_temp.limit_attempt('a_dispatcher',
    pg_temp.row_sql('a_tech1', pg_temp.fid(10), 'a_dispatcher')),
  'accepted', 'the tenth file of a job is taken');
select is(
  pg_temp.limit_attempt(w, pg_temp.row_sql('a_tech1', gen_random_uuid(), w)),
  'error P0004', tests.who(w) || ' cannot add an eleventh file')
from unnest(array['a_admin', 'a_dispatcher', 'a_tech1']) w;
select is(
  pg_temp.limit_attempt('owner',
    pg_temp.row_sql('a_tech1', gen_random_uuid(), 'a_dispatcher')),
  'error P0004', 'the limit holds for the database owner too');
select is(
  pg_temp.limit_attempt('a_tech2', pg_temp.row_sql('a_tech1', gen_random_uuid(), 'a_tech2')),
  'error 42501', 'someone without the job is refused as such, and learns nothing about its files');
select is(
  pg_temp.limit_attempt('a_dispatcher',
    pg_temp.row_sql('a_tech2', gen_random_uuid(), 'a_dispatcher')),
  'accepted', 'another job of the company has its own ten');

delete from public.job_files where id = pg_temp.fid(10);
select is(
  pg_temp.limit_attempt('a_dispatcher',
    format(
      'insert into public.job_files (id, company_id, job_id, object_path, original_name,
         content_type, size_bytes, uploaded_by)
       select i.id, %L, %L, %L || i.id || ''.png'', ''photo.png'', ''image/png'', 68, %L
       from (select gen_random_uuid() as id from generate_series(1, 2)) i',
      tests.company('a'), tests.job('a_tech1'),
      tests.company('a') || '/' || tests.job('a_tech1') || '/', tests.uid('a_dispatcher'))),
  'error P0004', 'one statement cannot take a job past ten either');
select is(
  (select count(*)::int from public.job_files where job_id = tests.job('a_tech1')), 9,
  'and it leaves the job as it was');

-- Sixty files per company

create function pg_temp.extra_job(c text, n int) returns uuid language sql as $$
  select (repeat(c, 8) || '-2222-4000-8000-0000000001' || lpad(n::text, 2, '0'))::uuid
$$;

-- An insert of one or more files of a job of company `c`, by `uploader`.
create function pg_temp.files_sql(c text, job uuid, uploader text, n int default 1)
returns text language sql as $$
  select format(
    'insert into public.job_files (id, company_id, job_id, object_path, original_name,
       content_type, size_bytes, uploaded_by)
     select i.id, %L, %L, %L || i.id || ''.png'', ''photo.png'', ''image/png'', 68, %L
     from (select gen_random_uuid() as id from generate_series(1, %s)) i',
    tests.company(c), job, tests.company(c) || '/' || job || '/', tests.uid(uploader), n)
$$;

create function pg_temp.fill(job uuid, n int) returns void language plpgsql as $$
begin
  execute pg_temp.files_sql('a', job, 'a_manager', n);
end $$;

create function pg_temp.files_of(c text) returns int language sql as $$
  select count(*)::int from public.job_files where company_id = tests.company(c)
$$;

create function pg_temp.remove_one(job uuid) returns void language sql as $$
  delete from public.job_files
  where id = (select id from public.job_files where job_id = job order by id limit 1)
$$;

delete from public.job_files;
delete from storage.objects where bucket_id = 'job-files';
insert into public.jobs (id, company_id, title, service_type, address)
select pg_temp.extra_job('a', n), tests.company('a'), 'Extra job ' || n, 'plumbing',
  '4 Dune Way, Northbay'
from generate_series(1, 7) n;
select pg_temp.fill(pg_temp.extra_job('a', n), 10) from generate_series(1, 5) n;
select pg_temp.fill(pg_temp.extra_job('a', 6), 9);

select is(pg_temp.files_of('a'), 59, 'company A holds 59 files, no job more than ten');
select is(
  pg_temp.limit_attempt('a_dispatcher',
    pg_temp.files_sql('a', pg_temp.extra_job('a', 7), 'a_dispatcher')),
  'accepted', 'the sixtieth file of a company is taken');
select is(
  pg_temp.limit_attempt(v.w, pg_temp.files_sql('a', v.job, v.w)),
  'error P0006',
  tests.who(v.w) || ' cannot add a 61st file, whatever room the job has')
from (values
  ('a_admin', pg_temp.extra_job('a', 7)),
  ('a_dispatcher', pg_temp.extra_job('a', 6)),
  ('a_tech1', tests.job('a_tech1'))
) v(w, job);
select throws_ok(
  pg_temp.files_sql('a', pg_temp.extra_job('a', 7), 'a_dispatcher'),
  'P0006', 'this company has reached its file limit',
  'the refusal names the limit of the company, for the database owner too');
select is(
  pg_temp.limit_attempt('a_tech2',
    pg_temp.files_sql('a', tests.job('a_tech1'), 'a_tech2')),
  'error 42501', 'someone without the job learns nothing about the files of the company');
select is(
  pg_temp.limit_attempt('b_dispatcher',
    pg_temp.files_sql('b', tests.job('b_tech1'), 'b_dispatcher')),
  'accepted', 'another company is not affected');

select pg_temp.remove_one(pg_temp.extra_job('a', 1));
select is(
  pg_temp.limit_attempt('a_dispatcher',
    pg_temp.files_sql('a', pg_temp.extra_job('a', 7), 'a_dispatcher')),
  'accepted', 'removing a file frees a slot');
select is(
  pg_temp.limit_attempt('a_dispatcher',
    pg_temp.files_sql('a', pg_temp.extra_job('a', 7), 'a_dispatcher')),
  'error P0006', 'and only one');

select pg_temp.remove_one(pg_temp.extra_job('a', 2));
select pg_temp.remove_one(pg_temp.extra_job('a', 2));
select is(
  pg_temp.limit_attempt('a_dispatcher',
    pg_temp.files_sql('a', pg_temp.extra_job('a', 7), 'a_dispatcher', 3)),
  'error P0006', 'one statement cannot take a company past sixty either');
select is(pg_temp.files_of('a'), 58, 'and it leaves the company as it was');

-- What is stored counts, with or without a row, and a file with its object counts once.
select pg_temp.fill(pg_temp.extra_job('a', 2), 1);
select pg_temp.store(object_path) from public.job_files where company_id = tests.company('a');
select is(
  pg_temp.limit_attempt('a_dispatcher',
    pg_temp.files_sql('a', pg_temp.extra_job('a', 7), 'a_dispatcher')),
  'accepted', 'a row and its stored object are one file');

delete from public.job_files where job_id = pg_temp.extra_job('a', 3);
select is(pg_temp.files_of('a'), 50, 'ten rows are gone and their objects are not');
select is(
  pg_temp.limit_attempt('a_dispatcher',
    pg_temp.files_sql('a', pg_temp.extra_job('a', 7), 'a_dispatcher')),
  'error P0006',
  'objects without rows still count, so they make no room');
select is(
  pg_temp.limit_attempt('b_dispatcher',
    pg_temp.files_sql('b', tests.job('b_tech1'), 'b_dispatcher')),
  'accepted', 'and they count against their own company only');

delete from storage.objects o
where o.bucket_id = 'job-files'
  and not exists (select 1 from public.job_files f where f.object_path = o.name);
select is(
  pg_temp.limit_attempt('a_dispatcher',
    pg_temp.files_sql('a', pg_temp.extra_job('a', 7), 'a_dispatcher')),
  'accepted', 'once the leftover objects are gone there is room again');

-- Rows without a stored object. Younger than 30 seconds, one is an upload in flight: a user
-- holds ten at most. Older, it is abandoned: with more than three of those, nothing is added.

delete from public.job_files;
delete from storage.objects where bucket_id = 'job-files';

create function pg_temp.refusal(label text, statement text) returns text
language plpgsql as $$
declare
  result text := 'accepted';
begin
  perform tests.login_as(label);
  begin
    execute statement;
  exception when others then
    result := sqlstate || ' ' || sqlerrm;
  end;
  perform tests.logout();
  return result;
end $$;

-- `n` files of a job of company A, added by `label` in their own name in one statement.
create function pg_temp.reserve(label text, job text, n int default 1) returns text
language sql as $$
  select pg_temp.refusal(label,
    pg_temp.files_sql(split_part(job, '_', 1), tests.job(job), label, n))
$$;

create function pg_temp.rows_of(label text) returns int language sql as $$
  select count(*)::int from public.job_files where uploaded_by = tests.uid(label)
$$;

create function pg_temp.too_many() returns text language sql as $$
  select 'P0007 finish or remove your unfinished uploads first'
$$;

-- `n` files in one statement, split over the jobs of technicians 1 and 2, as a job takes ten.
create function pg_temp.spread(label text, n int) returns text language sql as $$
  select pg_temp.refusal(label, format(
    'insert into public.job_files (id, company_id, job_id, object_path, original_name,
       content_type, size_bytes, uploaded_by)
     select i.id, %1$L, i.job, %1$L || ''/'' || i.job || ''/'' || i.id || ''.png'',
       ''photo.png'', ''image/png'', 68, %2$L
     from (select gen_random_uuid() as id,
             case when g %% 2 = 0 then %3$L::uuid else %4$L::uuid end as job
           from generate_series(1, %5$s) g) i',
    tests.company('a'), tests.uid(label), tests.job('a_tech1'), tests.job('a_tech2'), n))
$$;

-- Sets the age of `n` of a user's rows that have no object, as the database owner.
create function pg_temp.age(label text, n int, age interval) returns void language sql as $$
  update public.job_files set created_at = clock_timestamp() - age
  where id in (
    select f.id from public.job_files f
    where f.uploaded_by = tests.uid(label)
      and not exists (select 1 from storage.objects o
                      where o.bucket_id = 'job-files' and o.name = f.object_path)
    order by f.created_at desc, f.id
    limit n)
$$;

create function pg_temp.clear() returns void language sql as $$
  delete from public.job_files;
$$;

-- Ten in flight
select is(pg_temp.spread('a_dispatcher', 11), pg_temp.too_many(),
  'eleven uploads cannot be reserved in one statement');
select is(pg_temp.rows_of('a_dispatcher'), 0, 'and it leaves no row at all');
select is(pg_temp.spread('a_dispatcher', 10), 'accepted', 'ten can be in flight');
select is(pg_temp.reserve('a_dispatcher', 'a_open'), pg_temp.too_many(),
  'an eleventh is refused, on whatever job');
select is(pg_temp.reserve(w, 'a_open'), 'accepted', tests.who(w) || ' is not affected')
from unnest(array['a_manager', 'a_admin']) w;
select is(pg_temp.reserve('b_dispatcher', 'b_tech1'), 'accepted',
  'nor is a user of another company');

-- Three abandoned
select pg_temp.clear();
select is(pg_temp.reserve('a_dispatcher', 'a_tech1', 3), 'accepted', 'setup: 3 rows');
select pg_temp.age('a_dispatcher', 3, interval '31 seconds');
select is(pg_temp.reserve('a_dispatcher', 'a_tech1'), 'accepted',
  'with three abandoned rows a new upload still starts');
select is(pg_temp.reserve('a_dispatcher', 'a_tech1', 4), 'accepted',
  'and uploads in flight never count as abandoned');
select is(pg_temp.reserve('a_dispatcher', 'a_open', 3), pg_temp.too_many(),
  'abandoned rows count towards the ten as well');
select is(pg_temp.reserve('a_dispatcher', 'a_open', 2), 'accepted', 'ten in all');

select pg_temp.clear();
select is(pg_temp.reserve('a_dispatcher', 'a_tech1', 4), 'accepted', 'setup: 4 rows');
select pg_temp.age('a_dispatcher', 4, interval '25 seconds');
select is(pg_temp.reserve('a_dispatcher', 'a_tech1'), 'accepted',
  'a row of 25 seconds is still in flight');
select pg_temp.clear();
select is(pg_temp.reserve('a_dispatcher', 'a_tech1', 4), 'accepted', 'setup: 4 rows');
select pg_temp.age('a_dispatcher', 4, interval '31 seconds');
select is(pg_temp.reserve('a_dispatcher', 'a_open'), pg_temp.too_many(),
  'with four abandoned rows nothing is added, on whatever job');
select is(pg_temp.reserve('a_manager', 'a_tech1'), 'accepted',
  'another user is not affected by them');

-- The limits are the user's, across the companies they belong to.
insert into public.memberships (company_id, user_id, role, display_name)
values (tests.company('b'), tests.uid('a_dispatcher'), 'dispatcher', 'Also of B');
select is(
  pg_temp.refusal('a_dispatcher',
    pg_temp.files_sql('b', tests.job('b_tech1'), 'a_dispatcher')),
  pg_temp.too_many(), 'another company of the same user does not lift them');
delete from public.memberships
where company_id = tests.company('b') and user_id = tests.uid('a_dispatcher');

select is(
  pg_temp.would_affect('a_dispatcher',
    format('delete from public.job_files where id = %L',
      (select id from public.job_files where uploaded_by = tests.uid('a_dispatcher') limit 1))),
  '1', 'the uploader can remove an abandoned row');
delete from public.job_files
where id = (select id from public.job_files
            where uploaded_by = tests.uid('a_dispatcher') limit 1);
select is(pg_temp.reserve('a_dispatcher', 'a_open'), 'accepted',
  'and with three left a new upload starts');

-- Stored rows never count, however old.
select pg_temp.clear();
select is(pg_temp.spread('a_dispatcher', 10), 'accepted', 'setup: 10 rows');
select pg_temp.store(object_path) from public.job_files
where uploaded_by = tests.uid('a_dispatcher');
update public.job_files set created_at = clock_timestamp() - interval '1 day';
select is(pg_temp.reserve('a_dispatcher', 'a_open', 10), 'accepted',
  'stored files count neither as in flight nor as abandoned');

-- The age is measured by the clock, not from the start of the transaction: a row committed by a
-- transaction that started later than this one is in flight too.
select pg_temp.clear();
delete from storage.objects where bucket_id = 'job-files';
select is(pg_temp.reserve('a_dispatcher', 'a_tech1', 4), 'accepted', 'setup: 4 rows');
select pg_temp.age('a_dispatcher', 4, interval '0');
select is(pg_temp.reserve('a_dispatcher', 'a_tech1'), 'accepted',
  'a row dated after the start of the transaction is in flight');

-- The caller writes created_at, so a date ahead of the clock must not keep a row in flight.
select pg_temp.clear();
select is(
  pg_temp.refusal('a_dispatcher', format(
    'insert into public.job_files (id, company_id, job_id, object_path, original_name,
       content_type, size_bytes, uploaded_by, created_at)
     select i.id, %1$L, %2$L, %1$L || ''/'' || %2$L || ''/'' || i.id || ''.png'', ''photo.png'',
       ''image/png'', 68, %3$L, now() + interval ''1 day''
     from (select gen_random_uuid() as id from generate_series(1, 4)) i',
    tests.company('a'), tests.job('a_tech1'), tests.uid('a_dispatcher'))),
  pg_temp.too_many(), 'rows dated in the future count as abandoned');

-- A job with files cannot be deleted: the rows would cascade and the objects would stay,
-- counting against the company with nobody able to remove them.

delete from public.job_files;
delete from storage.objects where bucket_id = 'job-files';
select pg_temp.add_row('a_tech1', pg_temp.fid(1), 'a_dispatcher');

create function pg_temp.drop_job(job text) returns text language sql as $$
  select format('delete from public.jobs where id = %L', tests.job(job))
$$;

select is(
  pg_temp.refusal(w, pg_temp.drop_job('a_tech1')), '23503 job has files',
  tests.who(w) || ' cannot delete a job that has a file row')
from unnest(array['a_admin', 'a_manager']) w;
select is(
  pg_temp.would_affect(w, pg_temp.drop_job('a_tech1')), '0',
  tests.who(w) || ' deletes nothing and learns nothing about the files')
from unnest(array['a_dispatcher', 'a_tech1', 'b_manager']) w;
select throws_ok(pg_temp.drop_job('a_tech1'), '23503', 'job has files',
  'the database owner cannot delete it either');
-- The service role has no access to the helpers, so the statement is built before the switch.
select set_config('test.statement', pg_temp.drop_job('a_tech1'), true),
  set_config('test.refusal', 'accepted', true);
set local role service_role;
do $$
begin
  execute current_setting('test.statement');
exception when others then
  perform set_config('test.refusal', sqlstate || ' ' || sqlerrm, true);
end $$;
reset role;
select is(current_setting('test.refusal'), '23503 job has files', 'nor can the service role');

select is(
  pg_temp.would_affect('a_manager', pg_temp.drop_job('a_tech2')), '1',
  'another job of the company, with no file, is deleted as before');

select pg_temp.store(pg_temp.path('a_tech1', pg_temp.fid(1)));
select is(
  pg_temp.refusal('a_manager', pg_temp.drop_job('a_tech1')), '23503 job has files',
  'a job with a stored file cannot be deleted');
delete from public.job_files where id = pg_temp.fid(1);
select is(
  pg_temp.refusal('a_manager', pg_temp.drop_job('a_tech1')), '23503 job has files',
  'nor one with a stored object and no row');

select pg_temp.operation('storage.object.delete_many');
select is(
  tests.effect('a_manager', pg_temp.drop_object(pg_temp.path('a_tech1', pg_temp.fid(1))),
    'select count(*)::text from storage.objects where bucket_id = ''job-files'''),
  '0', 'the manager removes the object');
select is(
  tests.effect('a_manager', pg_temp.drop_job('a_tech1'),
    format('select count(*)::text from public.jobs where id = %L', tests.job('a_tech1'))),
  '0', 'and then the job is deleted');

-- A company goes with everything it has, files or not.
select pg_temp.add_row('a_open', pg_temp.fid(2), 'a_dispatcher');
select pg_temp.add_row('a_open', pg_temp.fid(3), 'a_dispatcher');
select pg_temp.store(pg_temp.path('a_open', pg_temp.fid(2)));
delete from public.companies where id = tests.company('a');
select is(
  (select count(*)::int from public.jobs where company_id = tests.company('a')), 0,
  'deleting a company removes its jobs, files or not');
select is(
  (select count(*)::int from public.job_files where company_id = tests.company('a')), 0,
  'and the rows of their files');
select is(
  (select count(*)::int from storage.objects
   where bucket_id = 'job-files' and name = pg_temp.path('a_open', pg_temp.fid(2))),
  1, 'the object stays, as the database cannot delete stored bytes');

select * from finish();
rollback;
