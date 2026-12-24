-- Invitations and memberships.
begin;
\ir 10_fixtures.sql

-- An invitee can't accept or promote themself with a plain update. They do see
-- their own row, so zero rows means the update policy stopped it.
select tests.login_as('00000000-0000-0000-0000-0000000000a5');
select tests.expect_rows('select 1 from public.project_members where user_id = auth.uid()', 1);
select tests.expect_rows('update public.project_members set role = ''admin'' where user_id = auth.uid()', 0);
select tests.expect_rows('update public.project_members set "invitationStatus" = ''accepted'' where user_id = auth.uid()', 0);
-- Neither can accepted members below admin, or someone who declined an admin role.
select tests.login_as('00000000-0000-0000-0000-0000000000a3');
select tests.expect_rows('update public.project_members set role = ''admin''', 0);
select tests.expect_rows('delete from public.project_members where user_id <> auth.uid()', 0);
select tests.login_as('00000000-0000-0000-0000-0000000000a6');
select tests.expect_rows('update public.project_members set "invitationStatus" = ''accepted''', 0);

-- Only admins add people.
do $$
declare
  who text;
begin
  foreach who in array array['a3', 'a4', 'a5', 'a6', 'a7'] loop
    perform tests.login_as(('00000000-0000-0000-0000-0000000000' || who)::uuid);
    perform tests.expect_error(
      'insert into public.project_members (project_id, user_id, role, "invitationStatus")
       values (''00000000-0000-0000-0000-0000000000b2'', auth.uid(), ''admin'', ''invited'')',
      '42501', 'violates row-level security policy');
  end loop;
end
$$;
select tests.login_anon();
select tests.expect_error('insert into public.project_members (role) values (''read'')', '42501', 'permission denied for table project_members');
select tests.expect_error('update public.project_members set role = ''admin''', '42501', 'permission denied for table project_members');
select tests.expect_error('delete from public.project_members', '42501', 'permission denied for table project_members');

-- Admins and owners can invite, but not add someone who hasn't agreed.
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
    -- Upserts take the same path.
    perform tests.expect_error(
      'insert into public.project_members (project_id, user_id, role, "invitationStatus")
       values (''00000000-0000-0000-0000-0000000000b1'', ''00000000-0000-0000-0000-0000000000a5'', ''read'', ''invited'')
       on conflict (project_id, user_id) do update set "invitationStatus" = ''accepted''', 'PT403', 'only the invited person');
  end loop;
end
$$;
select tests.login_as('00000000-0000-0000-0000-0000000000a2');
select tests.expect_rows(
  'insert into public.project_members (project_id, user_id, role, "invitationStatus", invited_at)
   values (''00000000-0000-0000-0000-0000000000b1'', ''00000000-0000-0000-0000-0000000000a7'', ''write'', ''invited'', now()) returning id', 1);
-- Changing the role of someone who already accepted is fine.
select tests.expect_rows('update public.project_members set role = ''write'', "invitationStatus" = ''accepted'' where user_id = ''00000000-0000-0000-0000-0000000000a4''', 1);
-- A consenting member's row can't be handed to someone else.
select tests.expect_error('update public.project_members set user_id = ''00000000-0000-0000-0000-0000000000a6'' where user_id = ''00000000-0000-0000-0000-0000000000a4''',
                          '42501', 'permission denied for table project_members');
select tests.expect_error('update public.project_members set project_id = ''00000000-0000-0000-0000-0000000000b2'' where user_id = ''00000000-0000-0000-0000-0000000000a4''',
                          '42501', 'permission denied for table project_members');
-- An admin of one project is nobody in another.
select tests.expect_error(
  'insert into public.project_members (project_id, user_id, role, "invitationStatus")
   values (''00000000-0000-0000-0000-0000000000b2'', ''00000000-0000-0000-0000-0000000000a7'', ''read'', ''invited'')',
  '42501', 'violates row-level security policy');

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
