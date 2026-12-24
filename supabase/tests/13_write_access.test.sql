-- Attacks on history, projects and profiles.
begin;
\ir 10_fixtures.sql

-- History can't be forged or rewritten directly, not even by the project owner.
do $$
declare
  who text;
  q   text;
begin
  foreach who in array array['a1', 'a3', 'a7', 'anon'] loop
    if who = 'anon' then
      perform tests.login_anon();
    else
      perform tests.login_as(('00000000-0000-0000-0000-0000000000' || who)::uuid);
    end if;
    foreach q in array array[
      'insert into public.commits (project_id, message, committer_id, seq) values (''00000000-0000-0000-0000-0000000000b2'', ''forged'', ''00000000-0000-0000-0000-0000000000a2'', 2)',
      'update public.commits set message = ''forged''',
      'delete from public.commits',
      'truncate public.commits'
    ] loop
      perform tests.expect_error(q, '42501', 'permission denied for table commits');
    end loop;
    foreach q in array array[
      'insert into public.file_tree (project_id, commit_id, commit_seq, path, name, type) values (''00000000-0000-0000-0000-0000000000b2'', ''00000000-0000-0000-0000-0000000000c3'', 1, ''x'', ''x'', ''file'')',
      'update public.file_tree set content = ''forged''',
      'delete from public.file_tree'
    ] loop
      perform tests.expect_error(q, '42501', 'permission denied for table file_tree');
    end loop;
    foreach q in array array[
      'insert into public.file_changes (commit_id, change_type) values (''00000000-0000-0000-0000-0000000000c3'', ''added'')',
      'update public.file_changes set additions = 0',
      'delete from public.file_changes'
    ] loop
      perform tests.expect_error(q, '42501', 'permission denied for table file_changes');
    end loop;
  end loop;
end
$$;

-- Second line of defence: with the grant restored by mistake, RLS still refuses.
select tests.logout();
grant insert, update, delete on public.commits to authenticated;
select tests.login_as('00000000-0000-0000-0000-0000000000a1');
select tests.expect_error(
  'insert into public.commits (project_id, message, seq) values (''00000000-0000-0000-0000-0000000000b2'', ''forged'', 2)',
  '42501', 'violates row-level security policy');
select tests.expect_rows('update public.commits set message = ''forged''', 0);
select tests.expect_rows('delete from public.commits', 0);
select tests.logout();
revoke insert, update, delete on public.commits from authenticated;

-- Projects: admins can edit the allowed columns only.
select tests.login_as('00000000-0000-0000-0000-0000000000a2');
select tests.expect_rows(
  'update public.projects set name = ''renamed'', description = ''d'', is_public = false, closed = true, updated_at = now()
    where id = ''00000000-0000-0000-0000-0000000000b1''', 1);
select tests.expect_error('update public.projects set ' || s || ' where id = ''00000000-0000-0000-0000-0000000000b1''',
                          '42501', 'permission denied for table projects')
  from unnest(array['created_by = auth.uid()', 'head_commit_id = ''00000000-0000-0000-0000-0000000000c1''',
                    'head_commit_id = null', 'id = gen_random_uuid()', 'created_at = now()']) s;
select tests.expect_error('insert into public.projects (name, created_by) values (''mine'', auth.uid())',
                          '42501', 'permission denied for table projects');
-- Only the owner deletes; an admin's delete matches nothing.
select tests.expect_rows('delete from public.projects', 0);

-- Writers, readers and strangers can't edit a project, even one they can see.
do $$
declare
  who text;
begin
  foreach who in array array['a3', 'a4', 'a5', 'a6', 'a7'] loop
    perform tests.login_as(('00000000-0000-0000-0000-0000000000' || who)::uuid);
    perform tests.expect_rows('update public.projects set description = ''hacked''', 0);
    perform tests.expect_rows('delete from public.projects', 0);
  end loop;
end
$$;
select tests.login_anon();
select tests.expect_error('update public.projects set description = ''hacked''', '42501', 'permission denied for table projects');
select tests.expect_error('delete from public.projects', '42501', 'permission denied for table projects');

-- Profiles: own row, allowed columns.
select tests.login_as('00000000-0000-0000-0000-0000000000a7');
select tests.expect_rows('update public.users set description = ''x'', avatar = ''x'', links = null, updated_at = now() where id = auth.uid()', 1);
select tests.expect_rows('update public.users set description = ''hacked'' where id <> auth.uid()', 0);
select tests.expect_error('update public.users set ' || s || ' where id = auth.uid()', '42501', 'permission denied for table users')
  from unnest(array['email = ''x@example.com''', 'id = gen_random_uuid()', 'provider = ''x''', 'created_at = now()']) s;
select tests.expect_error('insert into public.users (id, name) values (gen_random_uuid(), ''fake'')', '42501', 'permission denied for table users');
select tests.expect_error('delete from public.users where id = auth.uid()', '42501', 'permission denied for table users');
select tests.login_anon();
select tests.expect_error('update public.users set description = ''hacked''', '42501', 'permission denied for table users');

-- The owner can delete the project, and its history goes with it.
select tests.login_as('00000000-0000-0000-0000-0000000000a1');
select tests.expect_rows('delete from public.projects where id = ''00000000-0000-0000-0000-0000000000b1''', 1);
select tests.logout();
select tests.expect_rows('select 1 from public.commits where project_id = ''00000000-0000-0000-0000-0000000000b1''', 0);
select tests.expect_rows('select 1 from public.projects where id = ''00000000-0000-0000-0000-0000000000b2''', 1);

rollback;
