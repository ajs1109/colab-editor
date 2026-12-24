-- The avatars bucket (0006), tried as an attacker.
begin;
\ir 10_fixtures.sql

create function tests.upload(p_bucket text, p_name text) returns text language sql as $$
  select format('insert into storage.objects (bucket_id, name) values (%L, %L)', p_bucket, p_name)
$$;
grant execute on all functions in schema tests to anon, authenticated;

select tests.expect_rows($$
  select 1 from storage.buckets
   where id = 'avatars' and public and file_size_limit = 2 * 1024 * 1024
     and allowed_mime_types = array['image/png', 'image/jpeg', 'image/webp']$$, 1);

insert into storage.buckets (id, name) values ('other', 'other');
insert into storage.objects (bucket_id, name) values
  ('avatars', '00000000-0000-0000-0000-0000000000a1/victim-file.png'),
  ('other', 'free/for/all.txt');

-- Your own folder.
select tests.login_as('00000000-0000-0000-0000-0000000000a7');
select tests.expect_rows(tests.upload('avatars', '00000000-0000-0000-0000-0000000000a7/' || f), 1)
  from unnest(array['abcd1234.png', '0b7f3c1e-1111-4222-8333-444455556666.jpg', 'abcd_1234.webp']) f;
select tests.expect_rows('select 1 from storage.objects', 3); -- not the victim's, nor the other bucket's

-- Another folder, no folder, path tricks and other kinds of files.
select tests.expect_error(tests.upload('avatars', n), '42501', 'row-level security')
  from unnest(array[
    '00000000-0000-0000-0000-0000000000a1/abcd1234.png',
    '00000000-0000-0000-0000-0000000000a1/victim-file.png',
    'abcd1234.png',
    '/abcd1234.png',
    '/00000000-0000-0000-0000-0000000000a7/abcd1234.png',
    '00000000-0000-0000-0000-0000000000a7',
    '00000000-0000-0000-0000-0000000000a7/',
    '00000000-0000-0000-0000-0000000000a7//abcd1234.png',
    '00000000-0000-0000-0000-0000000000a7/.png',
    '00000000-0000-0000-0000-0000000000a7/sub/abcd1234.png',
    '00000000-0000-0000-0000-0000000000a7/../00000000-0000-0000-0000-0000000000a1/abcd1234.png',
    '00000000-0000-0000-0000-0000000000a7/..%2f00000000-0000-0000-0000-0000000000a1%2fabcd1234.png',
    '00000000-0000-0000-0000-0000000000a7\abcd1234.png',
    '00000000-0000-0000-0000-0000000000a7x/abcd1234.png',
    '00000000-0000-0000-0000-0000000000A7/abcd1234.png',
    '00000000-0000-0000-0000-0000000000a7/abcd1234.svg',
    '00000000-0000-0000-0000-0000000000a7/abcd1234.png.html',
    '00000000-0000-0000-0000-0000000000a7/abcd1234.PNG',
    '00000000-0000-0000-0000-0000000000a7/abcd1234',
    E'00000000-0000-0000-0000-0000000000a7/abcd1234.png\n',
    E'x\n00000000-0000-0000-0000-0000000000a7/abcd1234.png',
    '',
    null]) n;
select tests.expect_error(tests.upload('other', 'abcd1234.png'), '42501', 'row-level security');

-- Overwriting, moving and deleting someone else's file does nothing.
select tests.expect_rows('update storage.objects set metadata = ''{}'' where name like ''%victim%''', 0);
select tests.expect_rows('delete from storage.objects where name like ''%victim%''', 0);
-- Your own file can be deleted, but neither replaced nor moved.
select tests.expect_rows('update storage.objects set metadata = ''{}''', 0);
select tests.expect_rows(
  'delete from storage.objects where name = ''00000000-0000-0000-0000-0000000000a7/abcd1234.png''', 1);

-- Signed out: nothing at all.
select tests.login_anon();
select tests.expect_rows('select 1 from storage.objects', 0);
select tests.expect_rows('delete from storage.objects', 0);
select tests.expect_error(tests.upload('avatars', n), '42501', 'row-level security')
  from unnest(array['/abcd1234.png', '00000000-0000-0000-0000-0000000000a1/abcd1234.png', 'null/abcd1234.png']) n;

-- A loose policy made for something else must not open this bucket, and ours must not
-- get in the way of other buckets.
select tests.logout();
create policy "anything goes" on storage.objects for all to anon, authenticated using (true) with check (true);
select tests.login_as('00000000-0000-0000-0000-0000000000a7');
select tests.expect_error(
  tests.upload('avatars', '00000000-0000-0000-0000-0000000000a1/abcd1234.png'), '42501', 'row-level security');
select tests.expect_rows('delete from storage.objects where name like ''%victim%''', 0);
select tests.expect_rows('update storage.objects set metadata = ''{}'' where name like ''%victim%''', 0);
select tests.expect_error(
  'update storage.objects set bucket_id = ''avatars'', name = ''00000000-0000-0000-0000-0000000000a1/abcd1234.png''
    where bucket_id = ''other''', '42501', 'row-level security');
select tests.expect_error(
  'update storage.objects set name = ''00000000-0000-0000-0000-0000000000a1/abcd1234.png''
    where name = ''00000000-0000-0000-0000-0000000000a7/abcd_1234.webp''', '42501', 'row-level security');
select tests.expect_rows(tests.upload('other', 'mine.txt'), 1);
select tests.expect_rows('delete from storage.objects where bucket_id = ''other''', 2);
select tests.logout();
select tests.expect_rows('select 1 from storage.objects where name like ''%victim%''', 1);

-- Running the migration again changes nothing, and repairs the bucket's limits.
create temp table before as select * from pg_policies where schemaname = 'storage';
update storage.buckets set file_size_limit = null, allowed_mime_types = null where id = 'avatars';
\ir ../migrations/0006_storage.sql
select tests.expect_rows('select * from before except select * from pg_policies', 0);
select tests.expect_rows('select 1 from pg_policies where schemaname = ''storage'' and policyname like ''colab_avatars_%''', 4);
select tests.expect_value('select file_size_limit from storage.buckets where id = ''avatars''', '2097152');

rollback;
