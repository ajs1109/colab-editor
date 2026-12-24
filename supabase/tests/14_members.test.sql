-- Invitations and memberships.
begin;
\ir 10_fixtures.sql

-- An invitee can't promote themself with a plain update. They do see their own row, so
-- zero rows means the update policy stopped it.
select tests.login_as('00000000-0000-0000-0000-0000000000a5');
select tests.expect_rows('select 1 from public.project_members where user_id = auth.uid()', 1);
select tests.expect_rows('update public.project_members set role = ''admin'' where user_id = auth.uid()', 0);
-- Neither can accepted members below admin, or someone who declined an admin role.
select tests.login_as('00000000-0000-0000-0000-0000000000a3');
select tests.expect_rows('update public.project_members set role = ''admin''', 0);
select tests.expect_rows('delete from public.project_members where user_id <> auth.uid()', 0);
select tests.login_as('00000000-0000-0000-0000-0000000000a6');
select tests.expect_rows('update public.project_members set role = ''admin''', 0);

-- Nobody, admins and owners included, adds rows or changes anything but the role directly.
do $$
declare
  who text;
begin
  foreach who in array array['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'] loop
    perform tests.login_as(('00000000-0000-0000-0000-0000000000' || who)::uuid);
    perform tests.expect_error(q, '42501', 'permission denied for table project_members') from unnest(array[
      'insert into public.project_members (project_id, user_id, role, "invitationStatus")
       values (''00000000-0000-0000-0000-0000000000b2'', auth.uid(), ''admin'', ''invited'')',
      'insert into public.project_members (project_id, user_id, role, "invitationStatus")
       values (''00000000-0000-0000-0000-0000000000b1'', ''00000000-0000-0000-0000-0000000000a7'', ''read'', ''accepted'')',
      -- Upserts need the same right.
      'insert into public.project_members (project_id, user_id, role, "invitationStatus")
       values (''00000000-0000-0000-0000-0000000000b1'', ''00000000-0000-0000-0000-0000000000a5'', ''read'', ''invited'')
       on conflict (project_id, user_id) do update set role = ''admin''',
      'update public.project_members set "invitationStatus" = ''accepted''',
      'update public.project_members set user_id = auth.uid()',
      'update public.project_members set project_id = ''00000000-0000-0000-0000-0000000000b2''',
      'update public.project_members set invited_email = ''x@example.com''',
      'update public.project_members set invited_by = auth.uid()',
      'update public.project_members set joined_at = now()'
    ]) q;
  end loop;
end
$$;
select tests.login_anon();
select tests.expect_error('insert into public.project_members (role) values (''read'')', '42501', 'permission denied for table project_members');
select tests.expect_error('update public.project_members set role = ''admin''', '42501', 'permission denied for table project_members');
select tests.expect_error('delete from public.project_members', '42501', 'permission denied for table project_members');

-- Second line of defence: even if the rights to insert and to update the status came back,
-- the trigger from 0002 would stop an admin from adding someone who hasn't agreed.
select tests.logout();
savepoint with_old_rights;
grant insert, update on public.project_members to authenticated;
create policy test_insert on public.project_members for insert to authenticated with check (public.can_admin_project(project_id));
do $$
declare
  who text;
begin
  foreach who in array array['a1', 'a2'] loop
    perform tests.login_as(('00000000-0000-0000-0000-0000000000' || who)::uuid);
    perform tests.expect_error(
      'insert into public.project_members (project_id, user_id, role, "invitationStatus")
       values (''00000000-0000-0000-0000-0000000000b1'', ''00000000-0000-0000-0000-0000000000a7'', ''read'', ''accepted'')',
      'PT403', 'only the invited person');
    perform tests.expect_error(
      'update public.project_members set "invitationStatus" = ''accepted'' where user_id = ''' || u || '''', 'PT403', 'only the invited person')
      from unnest(array['00000000-0000-0000-0000-0000000000a5', '00000000-0000-0000-0000-0000000000a6']) u;
    perform tests.expect_error(
      'insert into public.project_members (project_id, user_id, role, "invitationStatus")
       values (''00000000-0000-0000-0000-0000000000b1'', ''00000000-0000-0000-0000-0000000000a5'', ''read'', ''invited'')
       on conflict (project_id, user_id) do update set "invitationStatus" = ''accepted''', 'PT403', 'only the invited person');
    -- A consenting member's row can't be handed to someone else.
    perform tests.expect_error(
      'update public.project_members set user_id = ''00000000-0000-0000-0000-0000000000a7'' where user_id = ''00000000-0000-0000-0000-0000000000a4''',
      'PT403', 'only the invited person');
  end loop;
end
$$;
select tests.logout();
rollback to savepoint with_old_rights;

-- Admins change roles, of members and of pending invitations, in their own project only.
insert into public.project_members (project_id, user_id, role, "invitationStatus") values
  ('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000a4', 'read', 'accepted');
select tests.login_as('00000000-0000-0000-0000-0000000000a2');
select tests.expect_rows('update public.project_members set role = ''write'', updated_at = now() where user_id = ''00000000-0000-0000-0000-0000000000a4''', 1);
select tests.expect_rows('update public.project_members set role = ''write'' where project_id = ''00000000-0000-0000-0000-0000000000b2''', 0);
select tests.expect_rows('delete from public.project_members where project_id = ''00000000-0000-0000-0000-0000000000b2''', 0);
select tests.expect_rows('update public.project_members set role = ''write'' where user_id = ''00000000-0000-0000-0000-0000000000a5''', 1);
select tests.expect_rows('update public.project_members set role = ''read'' where user_id = ''00000000-0000-0000-0000-0000000000a5''', 1);
select public.invite_member('00000000-0000-0000-0000-0000000000b1', 'oscar', null, 'write');

-- Accepting: only the pending invitee, only once, and the role stays as offered.
select tests.login_as('00000000-0000-0000-0000-0000000000a5');
select tests.expect_value('public.can_read_project(''00000000-0000-0000-0000-0000000000b1'')', 'false');
select public.respond_to_invite('00000000-0000-0000-0000-0000000000b1', true);
select tests.expect_value('public.project_role(''00000000-0000-0000-0000-0000000000b1'')', 'read');
select tests.expect_rows('select 1 from public.project_members where user_id = auth.uid() and joined_at is not null and updated_at is not null', 1);
select tests.expect_error('select public.respond_to_invite(''00000000-0000-0000-0000-0000000000b1'', false)', 'PT404', 'no pending invitation');

-- Declining gives no access, and can't be reversed by the invitee alone.
select tests.login_as('00000000-0000-0000-0000-0000000000a7');
select public.respond_to_invite('00000000-0000-0000-0000-0000000000b1', false);
select tests.expect_value('public.can_read_project(''00000000-0000-0000-0000-0000000000b1'')', 'false');
select tests.expect_rows('select 1 from public.project_members where "invitationStatus" = ''declined'' and joined_at is null', 1);
select tests.expect_error('select public.respond_to_invite(''00000000-0000-0000-0000-0000000000b1'', true)', 'PT404', 'no pending invitation');
select tests.expect_error('select public.respond_to_invite(''00000000-0000-0000-0000-0000000000b2'', true)', 'PT404', 'no pending invitation');

-- Nobody else's row was touched along the way.
select tests.logout();
select tests.expect_rows('select 1 from public.project_members where user_id = ''00000000-0000-0000-0000-0000000000a6'' and "invitationStatus" = ''declined''', 1);

select tests.login_anon();
select tests.expect_error('select public.respond_to_invite(''00000000-0000-0000-0000-0000000000b1'', true)', '42501', 'permission denied for function respond_to_invite');
-- The authenticated role without a user id.
select tests.logout();
set local role authenticated;
select tests.expect_error('select public.respond_to_invite(''00000000-0000-0000-0000-0000000000b1'', true)', 'PT401', 'not signed in');
reset role;

rollback;
