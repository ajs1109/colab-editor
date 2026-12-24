-- How much there can be (0009): projects, stored contents, avatars.
begin;
\ir 40_collab_fixtures.sql

create function tests.limit_to(p_name text, p_max bigint) returns void language plpgsql security definer as $$
begin
  update public.limits set max = p_max where name = p_name;
  if not found then raise exception 'no limit %', p_name; end if;
end
$$;
create function tests.commit(project text, path text, content text) returns text language sql as $$
  select format('select public.create_commit(p.id, ''m'', p.head_commit_id, t, tests.changes(p.id, t))
                   from public.projects p, (select %L::jsonb) x (t) where p.id = %L',
                jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('path', path, 'name', path, 'type', 'file', 'content', content,
                                                                       'is_deleted', content is null))),
                '00000000-0000-0000-0000-0000000000' || project)
$$;
create function tests.stored(project text) returns text language sql security definer as $$
  select bytes || '/' || checked_bytes from public.project_storage where project_id = ('00000000-0000-0000-0000-0000000000' || project)::uuid
$$;
create function tests.project_named(name text, readme text default '') returns text language sql as $$
  select format('select public.create_project(%L, '''', false, %L)', name, readme)
$$;
grant execute on all functions in schema tests to anon, authenticated;

-- Stored contents. Present: 'secret text' (11 bytes) in b1, 'open text' (9) in b2 --------

create function tests.bytes(project text) returns bigint language sql security definer as $$
  select bytes from public.project_storage where project_id = ('00000000-0000-0000-0000-0000000000' || project)::uuid
$$;
-- What tests.commit adds: a commit with a message of one byte and a file with a path of one byte.
create function tests.row_bytes() returns bigint language sql as 'select 501 + 506::bigint';
grant execute on all functions in schema tests to anon, authenticated;

select tests.expect_value('tests.stored(''b1'')', '514/503'); -- the fixtures wrote the rows themselves
\ir ../migrations/0009_limits.sql
-- Counted afresh, now with the history
select tests.expect_value('tests.bytes(''b1'') = 11 + (select sum(500 + octet_length(message)) from public.commits where project_id = tests.project())
                                                   + (select sum(500 + 6 * octet_length(path)) from public.file_tree where project_id = tests.project())', 'true');
select tests.expect_value('tests.stored(''b2'')', tests.bytes('b2') || '/' || tests.bytes('b2'));

select set_config('t.b1', tests.bytes('b1')::text, true), set_config('t.b2', tests.bytes('b2')::text, true);
select tests.limit_to('project_bytes', current_setting('t.b1')::bigint + tests.row_bytes() + 9);
select tests.act('a3');
select tests.expect_rows(tests.commit('b1', 'b', repeat('b', 9)), 1); -- exactly the limit
select tests.expect_value('tests.bytes(''b1'')', (current_setting('t.b1')::bigint + tests.row_bytes() + 9)::text);
select tests.expect_error(tests.commit('b1', 'c', 'c'), 'PT413', 'This project has reached its storage limit');
-- Also with contents that are there already: the history grows.
select tests.expect_error(tests.commit('b1', 'c', 'secret text'), 'PT413', 'This project has reached its storage limit');
select tests.expect_value('tests.bytes(''b1'')', (current_setting('t.b1')::bigint + tests.row_bytes() + 9)::text);
select tests.expect_rows('select 1 from public.file_tree where path = ''c''', 0);
-- Deleting is still possible.
select tests.expect_rows(tests.commit('b1', 'b', null), 1);
-- Another project isn't affected.
select tests.act('a1');
select tests.expect_rows(tests.commit('b2', 'x', 'x'), 1);
-- Long paths and messages count.
select tests.logout();
select tests.limit_to('project_bytes', 1000000);
select set_config('t.b1', tests.bytes('b1')::text, true);
select tests.act('a3');
select public.create_commit(tests.project(), repeat('m', 1000), head_commit_id,
         jsonb_build_array(jsonb_build_object('path', repeat('p', 200), 'name', repeat('p', 200), 'type', 'dir')), '[]')
  from public.projects where id = tests.project();
select tests.expect_value('tests.bytes(''b1'')', (current_setting('t.b1')::bigint + 1500 + 1700)::text);

-- All projects of the owner together, whoever commits.
select tests.logout();
select tests.limit_to('owner_bytes', tests.bytes('b1') + tests.bytes('b2') + tests.row_bytes() + 2);
select tests.act('a3');
select tests.expect_rows(tests.commit('b1', 'd', 'dd'), 1); -- exactly the limit
select tests.expect_error(tests.commit('b1', 'e', 'e'), 'PT413', 'projects of this owner');
select tests.act('a1');
select tests.expect_error(tests.commit('b2', 'e', 'e'), 'PT413', 'projects of this owner');
select tests.expect_error(tests.project_named('new', 'e'), 'PT413', 'projects of this owner');
select tests.expect_rows(tests.project_named('new'), 1);
-- The committer's own projects are another matter.
select tests.act('a3');
select tests.expect_rows(tests.project_named('mine', 'hello'), 1);

-- Far above every limit already: everything stays readable, and deleting makes room.
select tests.limit_to('project_bytes', 1);
select tests.limit_to('owner_bytes', 1);
select tests.act('a1');
select tests.expect_value('(select content from public.file_at_commit(tests.project(), ''d''))', 'dd');
select tests.expect_rows(tests.commit('b1', 'd', null), 1);
select tests.expect_error(tests.commit('b1', 'b', 'new'), 'PT413', 'storage limit');
select tests.expect_rows('delete from public.projects where id = tests.project()', 1);
select tests.expect_value('tests.stored(''b1'')', null);
select tests.limit_to('project_bytes', 1000000);
select tests.limit_to('owner_bytes', 20000);
select tests.expect_rows(tests.commit('b2', 'y', 'y'), 1);

-- Projects of one owner. olivia has two left. ------------------------------------------

select tests.limit_to('projects_owned', 3);
select tests.expect_rows(tests.project_named('third'), 1);
select tests.expect_error(tests.project_named('fourth'), 'PT413', 'at most 3 projects');
select tests.act('a7');
select tests.expect_rows(tests.project_named('fourth'), 1);
select tests.limit_to('projects_owned', 1); -- olivia is far above it now
select tests.act('a1');
select tests.expect_rows('select 1 from public.projects where created_by = auth.uid()', 3);
select tests.expect_rows('delete from public.projects where name in (''third'', ''new'')', 2);
select tests.expect_error(tests.project_named('fourth'), 'PT413', 'at most 1 projects');
select tests.expect_rows('delete from public.projects where name = ''open''', 1);
select tests.expect_rows(tests.project_named('fourth'), 1);

-- Avatars --------------------------------------------------------------------------------

select tests.logout();
select tests.limit_to('avatar_files', 2);
insert into storage.objects (bucket_id, name) values ('avatars', '00000000-0000-0000-0000-0000000000a1/abcd0000.png');
create function tests.upload(who text, file text) returns text language sql as $$
  select format('insert into storage.objects (bucket_id, name) values (''avatars'', %L)', '00000000-0000-0000-0000-0000000000' || who || '/' || file)
$$;
grant execute on all functions in schema tests to authenticated;
select tests.act('a7');
select tests.expect_rows(tests.upload('a7', 'abcd0001.png'), 1);
select tests.expect_rows(tests.upload('a7', 'abcd0002.png'), 1);
select tests.expect_error(tests.upload('a7', 'abcd0003.png'), '42501', 'row-level security');
select tests.act('a1');
select tests.expect_rows(tests.upload('a1', 'abcd0001.png'), 1);
select tests.act('a7');
select tests.expect_rows('delete from storage.objects where name like ''%abcd0001.png''', 1);
select tests.expect_rows(tests.upload('a7', 'abcd0003.png'), 1);
-- Other buckets are none of our business.
select tests.logout();
insert into storage.buckets (id, name) values ('other', 'other');
create policy "other" on storage.objects for insert to authenticated with check (bucket_id = 'other');
select tests.act('a7');
select tests.expect_rows('insert into storage.objects (bucket_id, name) values (''other'', ''x'')', 1);

-- Running the migration again keeps limits that were changed, and changes nothing else. ----

select tests.logout();
set constraints all immediate;
create temp table before as select name, max from public.limits;
create temp table before_storage as select * from public.project_storage;
create temp table before_policies as select * from pg_policies;
\ir ../migrations/0009_limits.sql
select tests.expect_rows('select * from before except select name, max from public.limits', 0);
select tests.expect_rows('select * from before_storage except select * from public.project_storage', 0);
select tests.expect_rows('select * from pg_policies except select * from before_policies', 0);

-- Text that can be written directly ---------------------------------------------------------

select tests.logout();
update public.users set description = repeat('x', 5000) where id = '00000000-0000-0000-0000-0000000000a5';
select tests.act('a5');
-- An old one that is too long may stay.
select tests.expect_rows('update public.users set updated_at = now(), description = description where id = auth.uid()', 1);
select tests.expect_error('update public.users set description = repeat(''y'', 4001) where id = auth.uid()', 'PT413', 'too long');
select tests.expect_rows('update public.users set description = repeat(''y'', 4000) where id = auth.uid()', 1);
select tests.expect_error('update public.users set avatar = repeat(''y'', 4001) where id = auth.uid()', 'PT413', 'too long');
select tests.expect_error('update public.users set links = array[to_jsonb(repeat(''y'', 70000))] where id = auth.uid()', 'PT413', 'too long');
select tests.expect_error('select public.create_project(''wordy'', repeat(''y'', 4001), false, '''')', 'PT413', 'too long');

rollback;
