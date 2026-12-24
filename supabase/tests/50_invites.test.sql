-- Inviting by username and by email, and answering.
begin;
\ir 10_fixtures.sql

-- rita (a4), ivan (a5) and oscar (a7) have confirmed their address. dana (a6) and wendy
-- (a3) have not. oscar's is stored with capitals.
update auth.users set email_confirmed_at = now()
 where id in ('00000000-0000-0000-0000-0000000000a4', '00000000-0000-0000-0000-0000000000a5', '00000000-0000-0000-0000-0000000000a7');
update auth.users set email = 'User7@Example.com' where id = '00000000-0000-0000-0000-0000000000a7';

create function tests.invite(username text, email text, role text default 'read',
                             project text default '00000000-0000-0000-0000-0000000000b1') returns text
language sql as $$
  select format('select public.invite_member(%L, %L, %L, %L)', project, username, email, role)
$$;
create function tests.as_user(who text) returns void language sql as $$
  select tests.login_as(('00000000-0000-0000-0000-0000000000' || who)::uuid)
$$;
grant execute on all functions in schema tests to anon, authenticated;

-- Who may invite ---------------------------------------------------------------

do $$
declare
  who text;
begin
  foreach who in array array['a3', 'a4'] loop -- writer, reader: not themselves, not others
    perform tests.as_user(who);
    perform tests.expect_error(q, 'PT403', 'only admins can invite') from unnest(array[
      tests.invite('oscar', null), tests.invite('wendy', null, 'admin'), tests.invite(null, 'new@example.com'),
      -- Learns nothing from invalid or unknown names either.
      tests.invite('nobody', null), tests.invite(null, 'nonsense'), tests.invite('oscar', null, 'king')]) q;
    perform tests.expect_error('select public.project_invitations(''00000000-0000-0000-0000-0000000000b1'')', 'PT403', 'only admins can see');
  end loop;
  foreach who in array array['a5', 'a6', 'a7'] loop -- invited, declined, stranger
    perform tests.as_user(who);
    perform tests.expect_error(tests.invite('oscar', null), 'PT404', 'project not found');
    perform tests.expect_error(tests.invite(null, 'new@example.com', 'admin'), 'PT404', 'project not found');
    perform tests.expect_error('select public.project_invitations(''00000000-0000-0000-0000-0000000000b1'')', 'PT404', 'project not found');
  end loop;
  -- An admin of one project is nobody in another, which here is public.
  perform tests.as_user('a2');
  perform tests.expect_error(tests.invite('adam', null, 'admin', '00000000-0000-0000-0000-0000000000b2'), 'PT403', 'only admins can invite');
  perform tests.expect_error('select public.project_invitations(''00000000-0000-0000-0000-0000000000b2'')', 'PT403', 'only admins can see');
  perform tests.expect_error(tests.invite('oscar', null, 'read', gen_random_uuid()::text), 'PT404', 'project not found');
  perform tests.expect_error(tests.invite('oscar', null, 'read', null), 'PT404', 'project not found');

  perform tests.login_anon();
  perform tests.expect_error(q, '42501', 'permission denied for function') from unnest(array[
    tests.invite('oscar', null), 'select public.my_invitations()',
    'select public.project_invitations(''00000000-0000-0000-0000-0000000000b2'')',
    'select public.respond_to_invite(''00000000-0000-0000-0000-0000000000b1'', true)']) q;
  perform tests.logout();
  perform tests.expect_error(tests.invite('oscar', null), 'PT401', 'not signed in');
end
$$;

-- What can be asked for ----------------------------------------------------------

select tests.as_user('a2');
select tests.expect_error(tests.invite('oscar', null, r), 'PT400', 'role must be') from unnest(array['owner', 'ADMIN', '', null]) r;
select tests.expect_error(tests.invite(null, null), 'PT400', 'either a username or an email');
select tests.expect_error(tests.invite('oscar', 'user7@example.com'), 'PT400', 'either a username or an email');
select tests.expect_error(tests.invite(n, null), 'PT404', 'user not found') from unnest(array['nobody', '', '%', 'os_ar']) n;
select tests.expect_error(tests.invite('olivia', null), 'PT400', 'owner cannot be invited');
select tests.expect_error(tests.invite('Olivia', null, 'read'), 'PT400', 'owner cannot be invited');
select tests.expect_error(tests.invite(n, null, 'admin'), 'PT409', 'already a member or invited')
  from unnest(array['adam', 'wendy', 'ivan', ' WENDY ']) n;
select tests.expect_error(tests.invite(null, 'USER2@example.com'), 'PT400', 'cannot invite yourself');
-- One plain address: nothing that could add a recipient, a header or markup.
select tests.expect_error(tests.invite(null, e), 'PT400', 'invalid email address') from unnest(array[
  '', 'x', '@example.com', 'x@', 'x@localhost', 'a b@example.com', 'a@example.com,b@example.com',
  'a@example.com;b@example.com', E'a@example.com\nBcc: b@example.com', E'a\r\n@example.com', 'a@b@example.com',
  'Bob <bob@example.com>', '"bob"@example.com', '<b>@example.com', 'a@-example.com', 'a@example..com',
  'a@example.com.', repeat('a', 65) || '@example.com', 'a@' || repeat('abcdefgh.', 30) || 'com',
  U&'\212Aate@example.com', 'josé@example.com']) e;

-- The answer is the same whether an address is unknown, has an account, has an unconfirmed
-- one, or belongs to a member or to the owner.
select tests.expect_rows(tests.invite(null, e), 1)
  from unnest(array['nobody@example.com', 'user7@example.com', 'user6@example.com', 'user3@example.com', 'user1@example.com', 'user4@example.com']) e;
select tests.expect_error(tests.invite(null, e), 'PT409', 'already a member or invited')
  from unnest(array['nobody@example.com', ' NoBody@Example.COM ', 'user7@example.com', 'User6@example.com']) e;
-- And so is what an admin can see afterwards.
select tests.expect_value('select count(*) from public.project_members where "invitationStatus" = ''invited'' and user_id is null', '6');
select tests.expect_value('select count(*) from public.project_invitations(''00000000-0000-0000-0000-0000000000b1'') where username is null', '6');
select tests.expect_value(
  'select string_agg(concat_ws(''|'', username, email, role, invited_by), '','' order by username nulls last, email)
     from public.project_invitations(''00000000-0000-0000-0000-0000000000b1'') where email is null or email like ''nobody%''',
  'ivan|read,nobody@example.com|read|adam');

-- The database itself allows one row per address, whatever the case, and none without a person.
select tests.logout();
select tests.expect_error(
  'insert into public.project_members (project_id, invited_email, role) values (''00000000-0000-0000-0000-0000000000b1'', ''NOBODY@example.com'', ''read'')',
  '23505', 'project_members_project_id_lower_invited_email_key');
select tests.expect_error(
  'insert into public.project_members (project_id, role) values (''00000000-0000-0000-0000-0000000000b1'', ''read'')',
  '23514', 'project_members_user_or_email_check');

-- Who sees invited addresses ------------------------------------------------------

do $$
declare
  who text;
begin
  foreach who in array array['a1', 'a2', 'a3', 'a4', 'a5', 'a7'] loop
    perform tests.as_user(who);
    perform tests.expect_error(q, '42501', 'permission denied for table project_members') from unnest(array[
      'select invited_email from public.project_members', 'select invited_by from public.project_members',
      'select * from public.project_members', 'select m from public.project_members m',
      'select id from public.project_members where invited_email = ''user7@example.com''',
      'select id from public.project_members order by invited_email',
      'update public.project_members set role = role returning invited_email']) q;
    perform tests.expect_error('select public.my_verified_email()', '42501', 'permission denied for function');
  end loop;
  -- Members don't even see that someone was invited or declined.
  perform tests.as_user('a4');
  perform tests.expect_rows('select 1 from public.project_members where "invitationStatus" <> ''accepted''', 0);
  perform tests.expect_rows('select id, project_id, user_id, role, "invitationStatus", invited_at, joined_at, created_at, updated_at from public.project_members', 3);
end
$$;

-- What an invitee sees, and claiming by address ------------------------------------

-- dana hasn't confirmed user6@example.com, so it isn't known to be hers.
select tests.as_user('a6');
select tests.expect_rows('select public.my_invitations()', 0);
select tests.expect_error('select public.respond_to_invite(''00000000-0000-0000-0000-0000000000b1'', ' || a || ')', 'PT404', 'no pending invitation')
  from unnest(array['true', 'false']) a;
-- Members and the owner aren't asked again, although their address was invited.
select tests.as_user('a4');
select tests.expect_rows('select public.my_invitations()', 0);
select tests.expect_error('select public.respond_to_invite(''00000000-0000-0000-0000-0000000000b1'', true)', 'PT404', 'no pending invitation');
select tests.logout();
update auth.users set email_confirmed_at = now() where id = '00000000-0000-0000-0000-0000000000a1';
select tests.as_user('a1');
select tests.expect_rows('select public.my_invitations()', 0);
select tests.expect_error('select public.respond_to_invite(''00000000-0000-0000-0000-0000000000b1'', true)', 'PT404', 'no pending invitation');
select tests.expect_value('public.project_role(''00000000-0000-0000-0000-0000000000b1'')', 'owner');

-- ivan was invited by name; he can't take one meant for an address that isn't his.
select tests.as_user('a5');
select tests.expect_value('select string_agg(concat_ws(''|'', project_name, owner_name, coalesce(inviter_name, ''-''), role, by_email), '','') from public.my_invitations()',
                          'secret|olivia|-|read|f');
select public.respond_to_invite('00000000-0000-0000-0000-0000000000b1', true);
select tests.expect_value('select count(*) from public.project_members where user_id = auth.uid()', '1');
select tests.expect_rows('select public.my_invitations()', 0);
select tests.expect_error('select public.respond_to_invite(''00000000-0000-0000-0000-0000000000b1'', true)', 'PT404', 'no pending invitation');

-- oscar has confirmed User7@Example.com, which matches whatever the case.
select tests.as_user('a7');
select tests.expect_value('select concat_ws(''|'', project_id, project_name, owner_name, inviter_name, role, by_email) from public.my_invitations()',
                          '00000000-0000-0000-0000-0000000000b1|secret|olivia|adam|read|t');
select tests.expect_rows('select 1 from public.projects where id = ''00000000-0000-0000-0000-0000000000b1''', 0);
select tests.expect_rows('select 1 from public.project_members', 0);
select tests.expect_error('select public.respond_to_invite(''00000000-0000-0000-0000-0000000000b1'', null)', 'PT400', 'accept must be');
select tests.expect_error('select public.respond_to_invite(null, true)', 'PT404', 'no pending invitation');
select tests.expect_error('select public.respond_to_invite(''00000000-0000-0000-0000-0000000000b2'', true)', 'PT404', 'no pending invitation');

-- Declining doesn't tell the admin whose address it was.
select public.respond_to_invite('00000000-0000-0000-0000-0000000000b1', false);
select tests.expect_rows('select 1 from public.projects where id = ''00000000-0000-0000-0000-0000000000b1''', 0);
select tests.expect_error('select public.respond_to_invite(''00000000-0000-0000-0000-0000000000b1'', true)', 'PT404', 'no pending invitation');
select tests.as_user('a2');
select tests.expect_rows('select 1 from public.project_members where user_id = ''00000000-0000-0000-0000-0000000000a7''', 0);
select tests.expect_rows('select 1 from public.project_members where "invitationStatus" = ''declined'' and user_id is null', 1);

-- Asking again is allowed, with another role. Accepting gives exactly that role.
select tests.expect_rows(tests.invite(null, 'user7@example.com', 'write'), 1);
select tests.as_user('a7');
select public.respond_to_invite('00000000-0000-0000-0000-0000000000b1', true);
select tests.expect_value('public.project_role(''00000000-0000-0000-0000-0000000000b1'')', 'write');
select tests.expect_rows('select 1 from public.project_members where user_id = auth.uid() and joined_at is not null', 1);
select tests.expect_rows('update public.project_members set role = ''admin''', 0);
select tests.expect_error(tests.invite('oscar', null, 'admin'), 'PT403', 'only admins can invite');
select tests.as_user('a2');
select tests.expect_error(tests.invite(q[1], q[2]), 'PT409', 'already a member or invited')
  from (values (array['oscar', null]), (array[null, 'user7@example.com'])) v(q);

-- Invited both ways: a declined invitation by name doesn't get in the way of one by email,
-- and answering by name doesn't give away that the address is the same person's.
select tests.logout();
update auth.users set email_confirmed_at = now() where id = '00000000-0000-0000-0000-0000000000a6';
select tests.as_user('a2');
select tests.expect_rows(tests.invite('dana', null, 'write'), 1); -- she declined before
select tests.as_user('a6');
select tests.expect_value('select string_agg(role || by_email, '','') from public.my_invitations()', 'writefalse');
select public.respond_to_invite('00000000-0000-0000-0000-0000000000b1', false);
select tests.as_user('a2');
select tests.expect_rows('select 1 from public.project_invitations(''00000000-0000-0000-0000-0000000000b1'') where email = ''user6@example.com''', 1);
select tests.as_user('a6');
select tests.expect_value('select string_agg(role || by_email, '','') from public.my_invitations()', 'readtrue');
select public.respond_to_invite('00000000-0000-0000-0000-0000000000b1', true);
select tests.expect_value('select string_agg(role || "invitationStatus", '','') from public.project_members where user_id = auth.uid()', 'readaccepted');

-- An address that only looks the same after Unicode case folding is someone else's.
select tests.logout();
insert into auth.users (id, email, email_confirmed_at) values ('00000000-0000-0000-0000-0000000000a8', U&'\212Aate@example.com', now());
select tests.as_user('a2');
select tests.expect_rows(tests.invite(null, 'kate@example.com', 'admin'), 1);
select tests.as_user('a8');
select tests.expect_rows('select public.my_invitations()', 0);
select tests.expect_error('select public.respond_to_invite(''00000000-0000-0000-0000-0000000000b1'', true)', 'PT404', 'no pending invitation');

-- Cancelling ends it, whoever holds the link.
select tests.logout();
update auth.users set email = 'kate@example.com' where id = '00000000-0000-0000-0000-0000000000a8';
select tests.as_user('a8');
select tests.expect_rows('select public.my_invitations()', 1);
select tests.as_user('a2');
select tests.expect_rows('delete from public.project_members where id = (select id from public.project_invitations(''00000000-0000-0000-0000-0000000000b1'') where email = ''kate@example.com'')', 1);
select tests.as_user('a8');
select tests.expect_error('select public.respond_to_invite(''00000000-0000-0000-0000-0000000000b1'', true)', 'PT404', 'no pending invitation');

rollback;
