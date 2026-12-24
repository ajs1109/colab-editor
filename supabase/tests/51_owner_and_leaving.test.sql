-- The owner's membership row, leaving, and what an admin can and cannot become.
begin;
\ir 10_fixtures.sql

-- Give the owner a row, as create_project does.
insert into public.project_members (id, project_id, user_id, role, "invitationStatus") values
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a1', 'admin', 'accepted');

-- Neither an admin nor the owner can demote or remove the owner. They see the row, so zero
-- rows means the policy stopped it.
do $$
declare
  who text;
begin
  foreach who in array array['a1', 'a2'] loop
    perform tests.login_as(('00000000-0000-0000-0000-0000000000' || who)::uuid);
    perform tests.expect_rows('select 1 from public.project_members where id = ''00000000-0000-0000-0000-0000000000e1''', 1);
    perform tests.expect_rows('update public.project_members set role = ''read'' where id = ''00000000-0000-0000-0000-0000000000e1''', 0);
    perform tests.expect_rows('delete from public.project_members where id = ''00000000-0000-0000-0000-0000000000e1''', 0);
  end loop;
end
$$;

-- An admin can't take over or delete the project.
select tests.login_as('00000000-0000-0000-0000-0000000000a2');
select tests.expect_error('update public.projects set created_by = auth.uid()', '42501', 'permission denied for table projects');
select tests.expect_error('update public.project_members set role = ''owner'' where user_id = auth.uid()', '23514', 'project_members_role_check');
select tests.expect_rows('delete from public.projects where id = ''00000000-0000-0000-0000-0000000000b1''', 0);
select tests.expect_value('public.project_role(''00000000-0000-0000-0000-0000000000b1'')', 'admin');

-- An admin who steps down can't step up again.
select tests.expect_rows('update public.project_members set role = ''read'' where user_id = auth.uid()', 1);
select tests.expect_rows('update public.project_members set role = ''admin'' where user_id = auth.uid()', 0);
select tests.expect_error('select public.invite_member(''00000000-0000-0000-0000-0000000000b1'', ''oscar'', null, ''admin'')', 'PT403', 'only admins can invite');

-- Anyone but the owner can leave; that touches nobody else.
select tests.login_as('00000000-0000-0000-0000-0000000000a4');
select tests.expect_rows('delete from public.project_members', 1);
select tests.expect_value('public.can_read_project(''00000000-0000-0000-0000-0000000000b1'')', 'false');
select tests.expect_error('select public.respond_to_invite(''00000000-0000-0000-0000-0000000000b1'', true)', 'PT404', 'no pending invitation');

-- Deleting an inviter's account keeps the invitation.
select tests.login_as('00000000-0000-0000-0000-0000000000a1');
select tests.expect_rows('update public.project_members set role = ''admin'' where user_id = ''00000000-0000-0000-0000-0000000000a2''', 1);
select tests.login_as('00000000-0000-0000-0000-0000000000a2');
select public.invite_member('00000000-0000-0000-0000-0000000000b1', 'oscar', null, 'read');
select tests.logout();
delete from auth.users where id = '00000000-0000-0000-0000-0000000000a2';
select tests.login_as('00000000-0000-0000-0000-0000000000a7');
select tests.expect_value('select project_name || coalesce(inviter_name, '' (gone)'') from public.my_invitations()', 'secret (gone)');

-- The owner's row goes with the project.
select tests.login_as('00000000-0000-0000-0000-0000000000a1');
select tests.expect_rows('delete from public.projects where id = ''00000000-0000-0000-0000-0000000000b1''', 1);
select tests.logout();
select tests.expect_rows('select 1 from public.project_members where project_id = ''00000000-0000-0000-0000-0000000000b1''', 0);

rollback;
