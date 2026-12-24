-- What happens to a username that was given up (0006).
begin;
\ir 10_fixtures.sql

-- A change of the caller's name, through the privileges the API has.
create function tests.rename(p_name text) returns text language sql as $$
  select format('update public.users set name = %L where id = auth.uid()', p_name)
$$;
-- Pretends that this many days have passed since every name was given up.
create function tests.days_later(p_days integer) returns void language sql as $$
  update public.username_redirects set created_at = created_at - make_interval(days => p_days)
$$;
grant execute on all functions in schema tests to anon, authenticated;

-- A chain a -> b -> c: both old names lead to the present one.
select tests.login_as('00000000-0000-0000-0000-0000000000a1'); -- olivia
select tests.expect_rows(tests.rename('olive'), 1);
select tests.expect_rows(tests.rename('liv'), 1);
select tests.expect_value('public.current_username(''olivia'')', 'liv');
select tests.expect_value('public.current_username(''OLIVE'')', 'liv');
select tests.expect_value('public.current_username(''liv'')', null);
select tests.expect_value('public.current_username(''nobody'')', null);
-- Saving without a change leaves no trace.
select tests.expect_rows(tests.rename('liv'), 1);
select tests.expect_rows('update public.users set description = ''hi'' where id = auth.uid()', 1);
select tests.expect_value('public.current_username(''liv'')', null);

-- Nobody else gets an old name, neither the first nor the middle one.
select tests.login_as('00000000-0000-0000-0000-0000000000a7'); -- oscar
select tests.expect_error(tests.rename(n), 'PT409', 'on hold') from unnest(array['olivia', 'olive']) n;
select tests.expect_error(tests.rename('liv'), '23505', 'users_name_key');
select tests.expect_error(tests.rename('api'), 'PT409', 'reserved');
select tests.expect_value('public.username_on_hold(''Olivia'')', 'true');
select tests.expect_value('public.username_on_hold(''liv'')', 'false');
-- A refused change changes nothing.
select tests.expect_value('select name from public.users where id = auth.uid()', 'oscar');
select tests.expect_value('public.current_username(''oscar'')', null);
-- New accounts neither.
select tests.logout();
insert into auth.users (id) values ('00000000-0000-0000-0000-0000000000a8');
select tests.expect_error(
  'insert into public.users (id, name) values (''00000000-0000-0000-0000-0000000000a8'', ''olivia'')', 'PT409', 'on hold');

-- Its former owner may return to it. It stops redirecting; the name left now does instead.
select tests.login_as('00000000-0000-0000-0000-0000000000a1');
select tests.expect_value('public.username_on_hold(''olivia'')', 'false');
select tests.expect_rows(tests.rename('olivia'), 1);
select tests.expect_value('public.current_username(''olivia'')', null);
select tests.expect_value('public.current_username(''olive'')', 'olivia');
select tests.expect_value('public.current_username(''liv'')', 'olivia');

-- Two people can't swap names, not even through a third name.
select tests.expect_rows(tests.rename('temp-name'), 1);
select tests.login_as('00000000-0000-0000-0000-0000000000a7');
select tests.expect_error(tests.rename('olivia'), 'PT409', 'on hold');

-- The hold lasts 90 days. The redirect goes on until someone takes the name.
select tests.logout();
select tests.days_later(89);
select tests.login_as('00000000-0000-0000-0000-0000000000a7');
select tests.expect_error(tests.rename('olivia'), 'PT409', 'on hold');
select tests.logout();
select tests.days_later(2);
select tests.login_as('00000000-0000-0000-0000-0000000000a7');
select tests.expect_value('public.username_on_hold(''olivia'')', 'false');
select tests.expect_value('public.current_username(''olivia'')', 'temp-name');
select tests.expect_rows(tests.rename('olivia'), 1);
select tests.expect_value('public.current_username(''olivia'')', null);
select tests.expect_value('public.current_username(''oscar'')', 'olivia');
-- The other old names of the first owner are unaffected.
select tests.expect_value('public.current_username(''liv'')', 'temp-name');
-- Given up again, the name now belongs to its last owner, with a fresh hold.
select tests.expect_rows(tests.rename('oscar'), 1);
select tests.expect_value('public.current_username(''olivia'')', 'oscar');
select tests.login_as('00000000-0000-0000-0000-0000000000a1');
select tests.expect_error(tests.rename('olivia'), 'PT409', 'on hold');

-- Having no name counts as giving it up, but leads nowhere.
select tests.expect_rows(tests.rename(null), 1);
select tests.expect_value('public.current_username(''temp-name'')', null);
select tests.expect_rows(tests.rename('temp-name'), 1);

-- A deleted account: its names lead nowhere, and stay reserved for a while. Its other
-- old names keep the date they had (91 days ago).
select tests.logout();
select tests.expect_rows('delete from auth.users where id = ''00000000-0000-0000-0000-0000000000a1''', 1);
select tests.login_as('00000000-0000-0000-0000-0000000000a7');
select tests.expect_error(tests.rename('temp-name'), 'PT409', 'on hold');
select tests.expect_value('public.current_username(''temp-name'')', null);
select tests.expect_value('public.current_username(''liv'')', null);
select tests.expect_rows(tests.rename('liv'), 1);
-- Rows of deleted accounts are cleared once they have no effect any more.
select tests.logout();
select tests.days_later(91);
delete from auth.users where id = '00000000-0000-0000-0000-0000000000a2';
select tests.expect_rows('select 1 from public.username_redirects where user_id is null', 1);
select tests.expect_rows('select 1 from public.username_redirects where old_name = ''adam''', 1);

-- Former names can't be listed or edited, and signed-out visitors can follow old links.
select tests.login_as('00000000-0000-0000-0000-0000000000a7');
select tests.expect_error(s, '42501', 'permission denied for table username_redirects')
  from unnest(array[
    'select * from public.username_redirects',
    'delete from public.username_redirects',
    'insert into public.username_redirects (old_name) values (''x'')',
    'update public.username_redirects set user_id = auth.uid()']) s;
select tests.login_anon();
select tests.expect_value('public.current_username(''oscar'')', 'liv');
select tests.expect_error('select * from public.username_redirects', '42501', 'permission denied for table username_redirects');
select tests.expect_error('select public.username_on_hold(''oscar'')', '42501', 'permission denied for function username_on_hold');

rollback;
