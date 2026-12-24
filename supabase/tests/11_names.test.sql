-- Username and project name rules, uniqueness, and the role check.
begin;
\ir 10_fixtures.sql

-- Usernames, as a user changing their own.
select tests.login_as('00000000-0000-0000-0000-0000000000a7');
select tests.expect_error(format('update public.users set name = %L where id = auth.uid()', n), 'PT400', 'username must be')
  from unnest(array['', 'ab', 'Oscar', 'has space', 'a/b', 'dot.name', 'ünicode', E'abc\n', E'abc\nabc', repeat('a', 21)]) n;
select tests.expect_error(format('update public.users set name = %L where id = auth.uid()', n), 'PT409', 'reserved')
  from unnest(array['api', 'login', 'create-account', 'new-project', '_next', 'admin', 'null', 'undefined']) n;
select tests.expect_error('update public.users set name = ''olivia'' where id = auth.uid()', '23505', 'users_name_key');
select tests.expect_rows(format('update public.users set name = %L where id = auth.uid()', n), 1)
  from unnest(array['abc', 'a_b-9', repeat('a', 20)]) n;
select tests.expect_rows('select 1 from public.reserved_names', 24);
select tests.expect_error('delete from public.reserved_names', '42501', 'permission denied for table reserved_names');

-- Project names, as the owner renaming.
select tests.login_as('00000000-0000-0000-0000-0000000000a1');
select tests.expect_error(
  format('update public.projects set name = %L where id = ''00000000-0000-0000-0000-0000000000b1''', n), 'PT400', 'project name must be')
  from unnest(array['', '.', '..', '.hidden', 'repo.git', 'has space', 'a/b', E'abc\n', repeat('a', 101), null]) n;
select tests.expect_error(
  'update public.projects set name = ''OPEN'' where id = ''00000000-0000-0000-0000-0000000000b1''', '23505', 'projects_created_by_lower_name_key');
select tests.expect_rows(
  format('update public.projects set name = %L where id = ''00000000-0000-0000-0000-0000000000b1''', n), 1)
  from unnest(array['a', 'My.Repo_1-x', 'git', repeat('a', 100)]) n;

-- The rules also hold on insert, for every role.
select tests.logout();
insert into auth.users (id) values ('00000000-0000-0000-0000-0000000000a8'), ('00000000-0000-0000-0000-0000000000a9');
select tests.expect_error('insert into public.users (id, name) values (''00000000-0000-0000-0000-0000000000a8'', ''No'')', 'PT400', 'username must be');
select tests.expect_error('insert into public.users (id, name) values (''00000000-0000-0000-0000-0000000000a8'', ''api'')', 'PT409', 'reserved');
select tests.expect_error('insert into public.projects (name) values (''a b'')', 'PT400', 'project name must be');
-- New accounts have no name yet; several may exist.
select tests.expect_rows('insert into public.users (id) values (''00000000-0000-0000-0000-0000000000a8''), (''00000000-0000-0000-0000-0000000000a9'')', 2);
-- Two owners can use the same project name.
select tests.expect_rows('insert into public.projects (name, created_by) values (''open'', ''00000000-0000-0000-0000-0000000000a2'')', 1);

-- Rows with an old-style name stay usable as long as the name isn't touched.
alter table public.users disable trigger check_username;
alter table public.projects disable trigger check_project_name;
update public.users set name = 'old name' where id = '00000000-0000-0000-0000-0000000000a7';
update public.projects set name = 'Old Project!' where id = '00000000-0000-0000-0000-0000000000b1';
alter table public.users enable trigger check_username;
alter table public.projects enable trigger check_project_name;
select tests.login_as('00000000-0000-0000-0000-0000000000a7');
select tests.expect_rows('update public.users set name = name, description = ''hi'' where id = auth.uid()', 1);
select tests.expect_error('update public.users set name = ''new name'' where id = auth.uid()', 'PT400', 'username must be');
select tests.login_as('00000000-0000-0000-0000-0000000000a1');
select tests.expect_rows('update public.projects set description = ''hi'' where id = ''00000000-0000-0000-0000-0000000000b1''', 1);

-- Member roles and one row per person and project.
select tests.expect_error(
  'update public.project_members set role = ''owner'' where user_id = ''00000000-0000-0000-0000-0000000000a4''', '23514', 'project_members_role_check');
select tests.logout();
select tests.expect_error(
  'insert into public.project_members (project_id, user_id, role, "invitationStatus")
   values (''00000000-0000-0000-0000-0000000000b1'', ''00000000-0000-0000-0000-0000000000a4'', ''admin'', ''invited'')',
  '23505', 'project_members_project_id_user_id_key');

rollback;
