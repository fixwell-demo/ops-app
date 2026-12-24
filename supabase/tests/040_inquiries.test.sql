-- inquiries: admin, manager and dispatcher read and write; only admin and manager delete;
-- technicians have no access.
begin;
select plan(72);
select tests.create_fixture();

create function pg_temp.is_office(label text) returns boolean language sql as $$
  select coalesce(tests.role_of(label) in ('admin', 'manager', 'dispatcher'), false)
$$;

create function pg_temp.may_delete(label text) returns boolean language sql as $$
  select coalesce(tests.role_of(label) in ('admin', 'manager'), false)
$$;

create function pg_temp.new_inquiry(c text, marker text) returns text language sql as $$
  select format(
    'insert into public.inquiries (company_id, source, service_type, customer_name, message)
     values (%L, %L, %L, %L, %L)',
    tests.company(c), 'phone', 'appliance_repair', marker, 'The oven does not heat.')
$$;

-- the kinds of service, as the shared inquiry.created contract sends them
select enum_has_labels('public', 'service_type',
  array['plumbing', 'electrical', 'cleaning', 'appliance_repair', 'other'],
  'a service is plumbing, electrical, cleaning, appliance repair or other');
select is(
  tests.effect('a_dispatcher',
    format('insert into public.inquiries (company_id, source, service_type, customer_name,
              message) values (%L, %L, %L, %L, %L)',
      tests.company('a'), 'form', 'other', 'other work', 'Can you hang two shelves?'),
    $$ select count(*)::text from public.inquiries where customer_name = 'other work' $$),
  '1', 'a dispatcher can record an inquiry for another kind of service');
delete from public.inquiries where customer_name = 'other work';

-- select
select is(
  tests.read_as(w, 'select id from public.inquiries'),
  tests.ids(tests.inquiry(split_part(w, '_', 1) || '1'),
    tests.inquiry(split_part(w, '_', 1) || '2')),
  tests.who(w) || ' sees the inquiries of their own company and no other')
from tests.members() w where pg_temp.is_office(w);
select is(
  tests.read_as(w, 'select id from public.inquiries'), '{}',
  tests.who(w) || ' sees no inquiry')
from tests.signed_in() w where not pg_temp.is_office(w);
select is(tests.read_as('anon', 'select id from public.inquiries'), 'error 42501',
  tests.who('anon') || ' cannot read inquiries');

-- insert
select is(
  tests.attempt(w,
    pg_temp.new_inquiry(case w when 'outsider' then 'a' else split_part(w, '_', 1) end,
      'refused ' || w),
    'public.inquiries'),
  '42501 unchanged',
  tests.who(w) || ' cannot create an inquiry in company ' ||
    upper(case w when 'outsider' then 'a' else split_part(w, '_', 1) end))
from tests.signed_in() w where not pg_temp.is_office(w);
select is(
  tests.attempt(w,
    pg_temp.new_inquiry(case w when 'outsider' then 'b' else tests.other(split_part(w, '_', 1)) end,
      'refused ' || w),
    'public.inquiries'),
  '42501 unchanged',
  tests.who(w) || ' cannot create an inquiry in company ' ||
    upper(case w when 'outsider' then 'b' else tests.other(split_part(w, '_', 1)) end))
from tests.signed_in() w;
select is(
  tests.attempt('anon', pg_temp.new_inquiry('a', 'refused anon'), 'public.inquiries'),
  '42501 unchanged',
  tests.who('anon') || ' cannot create an inquiry');
select is(
  tests.effect(w,
    pg_temp.new_inquiry(split_part(w, '_', 1), 'created by ' || w),
    format('select count(*)::text from public.inquiries
            where customer_name = %L and company_id = %L',
      'created by ' || w, tests.company(split_part(w, '_', 1)))),
  '1',
  tests.who(w) || ' can create an inquiry in their own company')
from tests.members() w where pg_temp.is_office(w);

-- update. No WHERE clause: it would bring the select policy into play and could hide an
-- update policy that is too wide.
select is(
  tests.attempt(w, format('update public.inquiries set message = %L', 'edited by ' || w),
    'public.inquiries'),
  'unchanged',
  tests.who(w) || ' cannot update any inquiry')
from tests.signed_in() w where not pg_temp.is_office(w);
select is(
  tests.attempt('anon', $$ update public.inquiries set message = 'edited' $$,
    'public.inquiries'),
  '42501 unchanged',
  tests.who('anon') || ' cannot update an inquiry');
select is(
  tests.attempt(w,
    format('update public.inquiries set message = %L where id = %L', 'edited by ' || w,
      tests.inquiry(tests.other(split_part(w, '_', 1)) || '1')),
    'public.inquiries'),
  'unchanged',
  tests.who(w) || ' cannot update an inquiry of the other company')
from tests.members() w where pg_temp.is_office(w);
select is(
  tests.effect(w,
    format('update public.inquiries set message = %L', 'edited by ' || w),
    format('select tests.ids(variadic array_agg(distinct company_id))
            from public.inquiries where message = %L', 'edited by ' || w)),
  tests.ids(tests.company(split_part(w, '_', 1))),
  tests.who(w) || ' can update inquiries of their own company, and only those')
from tests.members() w where pg_temp.is_office(w);

-- delete
select is(
  tests.attempt(w, 'delete from public.inquiries', 'public.inquiries'),
  'unchanged',
  tests.who(w) || ' cannot delete any inquiry')
from tests.signed_in() w where not pg_temp.may_delete(w);
select is(
  tests.attempt('anon', 'delete from public.inquiries', 'public.inquiries'),
  '42501 unchanged',
  tests.who('anon') || ' cannot delete an inquiry');
select is(
  tests.attempt(w,
    format('delete from public.inquiries where id = %L',
      tests.inquiry(tests.other(split_part(w, '_', 1)) || '1')),
    'public.inquiries'),
  'unchanged',
  tests.who(w) || ' cannot delete an inquiry of the other company')
from tests.members() w where pg_temp.may_delete(w);
select is(
  tests.effect(w,
    format('delete from public.inquiries where customer_name = %L', 'created by ' || w),
    format('select count(*)::text from public.inquiries where customer_name = %L',
      'created by ' || w)),
  '0',
  tests.who(w) || ' can delete an inquiry of their own company')
from tests.members() w where pg_temp.may_delete(w);

-- Last, because it empties company A.
select is(
  tests.effect('a_admin', 'delete from public.inquiries',
    format(
      'select tests.ids(variadic array_agg(id)) from public.inquiries
       where company_id in (%L, %L) and customer_name not like %L',
      tests.company('a'), tests.company('b'), 'created by %')),
  tests.ids(tests.inquiry('b1'), tests.inquiry('b2')),
  'an admin of company A deleting every inquiry leaves company B untouched');

select * from finish();
rollback;
