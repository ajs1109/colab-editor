-- Helpers, and who can see which rows.
begin;
\ir 10_fixtures.sql

-- What each person may do on the private and the public project.
do $$
declare
  c record;
begin
  for c in
    select * from (values
      --  user  private: role, read, write, admin       public: role, write
      ('a1', 'owner', true,  true,  true,  'owner', true),
      ('a2', 'admin', true,  true,  true,  null,    false),
      ('a3', 'write', true,  true,  false, null,    false),
      ('a4', 'read',  true,  false, false, null,    false),
      ('a5', null,    false, false, false, null,    false),
      ('a6', null,    false, false, false, null,    false),
      ('a7', null,    false, false, false, null,    false),
      ('',   null,    false, false, false, null,    false)
    ) v(who, role, can_read, can_write, can_admin, pub_role, pub_write)
  loop
    if c.who = '' then
      perform tests.login_anon();
    else
      perform tests.login_as(('00000000-0000-0000-0000-0000000000' || c.who)::uuid);
    end if;
    begin
      perform tests.expect_value('public.project_role(''00000000-0000-0000-0000-0000000000b1'')', c.role);
      perform tests.expect_value('public.can_read_project(''00000000-0000-0000-0000-0000000000b1'')', c.can_read::text);
      perform tests.expect_value('public.can_write_project(''00000000-0000-0000-0000-0000000000b1'')', c.can_write::text);
      perform tests.expect_value('public.can_admin_project(''00000000-0000-0000-0000-0000000000b1'')', c.can_admin::text);
      perform tests.expect_value('public.project_role(''00000000-0000-0000-0000-0000000000b2'')', c.pub_role);
      perform tests.expect_value('public.can_read_project(''00000000-0000-0000-0000-0000000000b2'')', 'true');
      perform tests.expect_value('public.can_write_project(''00000000-0000-0000-0000-0000000000b2'')', c.pub_write::text);
      -- Unknown and null projects: false, never null.
      perform tests.expect_value('public.can_read_project(gen_random_uuid())', 'false');
      perform tests.expect_value('public.can_write_project(null)', 'false');
      perform tests.expect_value('public.can_admin_project(null)', 'false');

      -- The same through the tables: rows of the private project, then of the public one.
      perform tests.expect_rows('select 1 from public.projects where id = ''00000000-0000-0000-0000-0000000000b1''', c.can_read::int);
      perform tests.expect_rows('select 1 from public.commits where project_id = ''00000000-0000-0000-0000-0000000000b1''', 2 * c.can_read::int);
      perform tests.expect_rows('select 1 from public.file_tree where project_id = ''00000000-0000-0000-0000-0000000000b1''', c.can_read::int);
      perform tests.expect_rows('select 1 from public.file_changes where commit_id = ''00000000-0000-0000-0000-0000000000c1''', c.can_read::int);
      -- Members see who has joined; only admins also see the invited and the declined.
      -- An invited or declined person sees their own membership row and no other.
      perform tests.expect_rows('select 1 from public.project_members',
        case when c.can_admin then 5 when c.can_read then 3 when c.who in ('a5', 'a6') then 1 else 0 end);

      perform tests.expect_rows('select 1 from public.projects where id = ''00000000-0000-0000-0000-0000000000b2''', 1);
      perform tests.expect_rows('select 1 from public.commits where project_id = ''00000000-0000-0000-0000-0000000000b2''', 1);
      perform tests.expect_rows('select 1 from public.file_tree where project_id = ''00000000-0000-0000-0000-0000000000b2''', 1);
      perform tests.expect_rows('select 1 from public.file_changes where commit_id = ''00000000-0000-0000-0000-0000000000c3''', 1);
    exception when others then
      raise exception 'as "%": %', c.who, sqlerrm;
    end;
  end loop;
end
$$;

-- A signed-in user cannot read email, not even their own, by any route.
select tests.login_as('00000000-0000-0000-0000-0000000000a7');
select tests.expect_rows('select id, created_at, name, description, avatar, updated_at, links, provider from public.users', 7);
select tests.expect_error(q, '42501', 'permission denied for table users') from unnest(array[
  'select email from public.users',
  'select * from public.users',
  'select u from public.users u',
  'select id from public.users where email = ''user1@example.com''',
  'select id from public.users order by email',
  'update public.users set description = email where id = auth.uid()',
  'update public.users set updated_at = now() where id = auth.uid() returning email'
]) q;
select tests.login_anon();
select tests.expect_rows('select id, name from public.users', 7);
select tests.expect_error('select email from public.users', '42501', 'permission denied for table users');

-- Leaving, or being removed, ends access at once.
select tests.login_as('00000000-0000-0000-0000-0000000000a4');
select tests.expect_rows('select 1 from public.file_tree where project_id = ''00000000-0000-0000-0000-0000000000b1''', 1);
select tests.expect_rows('delete from public.project_members where user_id = auth.uid()', 1);
select tests.expect_rows('select 1 from public.file_tree where project_id = ''00000000-0000-0000-0000-0000000000b1''', 0);
select tests.login_as('00000000-0000-0000-0000-0000000000a2');
select tests.expect_rows('delete from public.project_members where user_id = ''00000000-0000-0000-0000-0000000000a3''', 1);
select tests.login_as('00000000-0000-0000-0000-0000000000a3');
select tests.expect_rows('select 1 from public.projects where id = ''00000000-0000-0000-0000-0000000000b1''', 0);
select tests.expect_rows('select 1 from public.commits where project_id = ''00000000-0000-0000-0000-0000000000b1''', 0);
select tests.expect_rows('select 1 from public.file_tree where project_id = ''00000000-0000-0000-0000-0000000000b1''', 0);
select tests.expect_rows('select 1 from public.file_changes where commit_id = ''00000000-0000-0000-0000-0000000000c1''', 0);
select tests.expect_rows('select 1 from public.project_members', 0);
select tests.expect_value('public.can_write_project(''00000000-0000-0000-0000-0000000000b1'')', 'false');

rollback;
