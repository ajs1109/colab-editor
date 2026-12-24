-- How often things can be done (0009): invitations, projects, commits, username changes.
begin;
\ir 40_collab_fixtures.sql

create function tests.limit_to(p_name text, p_max bigint) returns void language plpgsql security definer as $$
begin
  update public.limits set max = p_max where name = p_name;
  if not found then raise exception 'no limit %', p_name; end if;
end
$$;
-- Pretends that time has passed for the counters.
create function tests.later(p_time interval) returns void language sql security definer as $$
  update public.rate_counters set expires_at = expires_at - p_time
$$;
create function tests.used(p_name text) returns text language sql security definer as $$
  select string_agg(used::text, ',' order by used) from public.rate_counters where name = p_name
$$;
create function tests.invite(email text, project text default 'b1', username text default null) returns text language sql as $$
  select format('select public.invite_member(%L, %L, %L, ''read'')', '00000000-0000-0000-0000-0000000000' || project, username, email)
$$;
create function tests.commit(path text, content text default 'x', project text default 'b1') returns text language sql as $$
  select format('select public.create_commit(p.id, ''m'', p.head_commit_id, t, tests.changes(p.id, t))
                   from public.projects p, (select %L::jsonb) x (t) where p.id = %L',
                jsonb_build_array(jsonb_build_object('path', path, 'name', path, 'type', 'file', 'content', content)),
                '00000000-0000-0000-0000-0000000000' || project)
$$;
create function tests.project_named(name text) returns text language sql as $$
  select format('select public.create_project(%L, '''', false, '''')', name)
$$;
create function tests.rename(name text) returns text language sql as $$
  select format('update public.users set name = %L where id = auth.uid()', name)
$$;
grant execute on all functions in schema tests to anon, authenticated;

-- Nobody but the functions can see or change limits and counters -------------------

do $$
declare
  who text;
  t   text;
  f   record;
begin
  foreach who in array array['anon', 'authenticated'] loop
    foreach t in array array['public.limits', 'public.rate_counters', 'public.project_storage'] loop
      if has_any_column_privilege(who, t, 'select, insert, update, references')
         or has_table_privilege(who, t, 'delete, truncate, trigger') then
        raise exception '% has access to %', who, t;
      end if;
    end loop;
    for f in select p.oid::regprocedure as sig from pg_proc p
              where p.pronamespace = 'public'::regnamespace
                and p.proname in ('limit_max', 'check_rate', 'clean_rate_counters', 'mailbox_key', 'limit_projects', 'limit_commits',
                                  'count_blob', 'limit_storage', 'limit_username_changes', 'track_draft', 'limit_drafts', 'collab_spend') loop
      if has_function_privilege(who, f.sig, 'execute') then
        raise exception '% can call %', who, f.sig;
      end if;
    end loop;
  end loop;
end
$$;
select tests.act('a1');
select tests.expect_error(q, '42501', 'permission denied for table') from unnest(array[
  'select * from public.limits', 'update public.limits set max = 999999', 'select * from public.rate_counters',
  'delete from public.rate_counters', 'select * from public.project_storage', 'update public.project_storage set bytes = 0']) q;
select tests.expect_error('select public.check_rate(''commits_day'', ''x'', ''m'', -999)', '42501', 'permission denied for function');

-- Invitations by one person --------------------------------------------------------

select tests.logout();
select tests.limit_to('invites_hour', 3);
select tests.act('a2');
select tests.expect_rows(tests.invite('one@x.io'), 1);
-- What fails isn't counted.
select tests.expect_error(tests.invite('one@x.io'), 'PT409', 'already');
select tests.expect_error(tests.invite('nonsense'), 'PT400', 'invalid email');
select tests.expect_error(tests.invite(null, 'b1', 'nobody'), 'PT404', 'user not found');
select tests.expect_rows(tests.invite(null, 'b1', 'oscar'), 1);
select tests.expect_rows(tests.invite('three@x.io'), 1);
select tests.expect_value('tests.used(''invites_hour'')', '3');
-- Above the limit nothing is looked up: the answer is the same for anything. Cancelling
-- doesn't give an invitation back, and being refused isn't counted.
select tests.expect_rows('delete from public.project_members where "invitationStatus" = ''invited''', 4);
select tests.expect_error(q, 'PT429', 'Too many invitations. Try again later.') from unnest(array[
  tests.invite('four@x.io'), tests.invite('nonsense'), tests.invite(null, 'b1', 'nobody'), tests.invite(null, 'b1', 'olivia'),
  tests.invite('four@x.io', 'b2'), tests.invite('four@x.io', 'ff')]) q;
select tests.expect_value('tests.used(''invites_hour'')', '3');
-- Someone else is unaffected.
select tests.act('a1');
select tests.expect_rows(tests.invite('four@x.io'), 1);
-- The hour ends an hour after the first one, no matter how often one was refused. The day goes on.
select tests.later('59 minutes');
select tests.act('a2');
select tests.expect_error(tests.invite('five@x.io'), 'PT429', 'Too many invitations');
select tests.later('1 minute');
select tests.expect_rows(tests.invite('five@x.io'), 1);
select tests.expect_value('tests.used(''invites_hour'')', '1,1');
select tests.expect_value('tests.used(''invites_day'')', '1,4');
select tests.limit_to('invites_hour', 1000);
select tests.limit_to('invites_day', 5);
select tests.expect_rows(tests.invite('six@x.io'), 1);
select tests.expect_error(tests.invite('seven@x.io'), 'PT429', 'Too many invitations');
select tests.later('1 day');
select tests.expect_rows(tests.invite('seven@x.io'), 1);
select tests.limit_to('invites_day', 1000);

-- Invitations to one project, by several admins
select tests.later('1 day');
select tests.limit_to('invites_project_day', 2);
select tests.expect_rows(tests.invite('p1@x.io'), 1);
select tests.act('a1');
select tests.expect_rows(tests.invite('p2@x.io'), 1);
select tests.expect_error(tests.invite('p3@x.io'), 'PT429', 'Too many invitations. Try again later.');
select tests.expect_rows(tests.invite('p3@x.io', 'b2'), 1); -- another project
select tests.limit_to('invites_project_day', 1000);

-- Invitations to one address, by one person: cancelled and repeated, in two projects, and
-- with variants that reach the same mailbox.
select tests.later('1 day');
select tests.limit_to('invites_same_address_day', 3);
select tests.limit_to('invites_address_day', 4);
select tests.expect_rows(tests.invite('v.ictim@gmail.com'), 1);
select tests.expect_rows('delete from public.project_members where "invitationStatus" = ''invited''', 8);
select tests.expect_rows(tests.invite(' V.ictim@Gmail.com'), 1);
select tests.expect_rows(tests.invite('victim+2@googlemail.com', 'b2'), 1);
select tests.expect_error(tests.invite('vic.tim+3@gmail.com'), 'PT429', 'Too many invitations. Try again later.');
select tests.expect_rows(tests.invite('victim@example.com'), 1);
-- By others: one more, whoever asks.
select tests.act('a2');
select tests.expect_rows(tests.invite('victim@gmail.com'), 1);
select tests.expect_error(tests.invite('victim+4@gmail.com'), 'PT429', 'Too many invitations. Try again later.');
-- Those who may not invite don't learn that this address has reached its limit.
select tests.act('a3');
select tests.expect_error(tests.invite('victim+4@gmail.com'), 'PT403', 'only admins');
select tests.act('a7');
select tests.expect_error(tests.invite('victim+4@gmail.com'), 'PT404', 'project not found');
select tests.act('a2');
select tests.later('1 day');
select tests.expect_rows(tests.invite('victim+4@gmail.com'), 1);
-- Addresses aren't kept in the counters.
select tests.logout();
select tests.expect_rows('select 1 from public.rate_counters where subject like ''%@%'' or subject like ''%victim%''', 0);
select tests.expect_value('public.mailbox_key(''a+b@x.io'') = public.mailbox_key(''A@x.io'')', 'true');
select tests.expect_value('public.mailbox_key(''a.b@x.io'') = public.mailbox_key(''ab@x.io'')', 'false');
select tests.expect_value('public.mailbox_key(''+a@x.io'') = public.mailbox_key(''+b@x.io'')', 'false');

-- Projects ------------------------------------------------------------------------

select tests.limit_to('projects_hour', 2);
select tests.act('a7');
select tests.expect_rows(tests.project_named('p1'), 1);
select tests.expect_error(tests.project_named('p1'), 'PT409', 'already exists');
select tests.expect_error(tests.project_named('.p'), 'PT400', 'project name');
select tests.expect_rows(tests.project_named('p2'), 1);
select tests.expect_error(tests.project_named('p3'), 'PT429', 'too many projects');
select tests.expect_rows('delete from public.projects', 2); -- deleting is always possible, and gives nothing back
select tests.expect_error(tests.project_named('p3'), 'PT429', 'too many projects');
select tests.act('a6');
select tests.expect_rows(tests.project_named('p3'), 1);
select tests.act('a7');
select tests.later('1 hour');
select tests.expect_rows(tests.project_named('p3'), 1);
select tests.limit_to('projects_day', 3);
select tests.expect_error(tests.project_named('p4'), 'PT429', 'too many projects');
select tests.later('23 hours');
select tests.expect_rows(tests.project_named('p4'), 1);

-- Commits: per person, across projects ------------------------------------------------

select tests.limit_to('commits_hour', 2);
select tests.act('a1');
select tests.expect_rows(tests.commit('c1'), 1);
select tests.expect_error(tests.commit('../x'), 'PT422', 'invalid path');
select tests.expect_rows(tests.commit('c2', 'x', 'b2'), 1);
select tests.expect_error(tests.commit('c3'), 'PT429', 'too many commits');
select tests.expect_rows('select 1 from public.file_tree where path = ''c3''', 0);
select tests.act('a3');
select tests.expect_rows(tests.commit('c3'), 1); -- the project itself isn't blocked
select tests.act('a1');
select tests.later('1 hour');
select tests.expect_rows(tests.commit('c4'), 1);
select tests.limit_to('commits_day', 3);
select tests.expect_error(tests.commit('c5'), 'PT429', 'too many commits');
select tests.later('23 hours');
select tests.limit_to('commit_files_day', 1);
select tests.expect_rows(tests.commit('c5'), 1);
select tests.expect_error(tests.commit('c6'), 'PT429', 'too many files');
select tests.later('1 day');
select tests.expect_rows(tests.commit('c6'), 1);

-- Usernames -----------------------------------------------------------------------------

select tests.limit_to('username_changes', 2);
select tests.act('a5'); -- ivan
select tests.expect_rows(tests.rename('ivan1'), 1);
select tests.expect_rows(tests.rename('ivan1'), 1); -- no change
select tests.expect_rows('update public.users set description = ''hi'' where id = auth.uid()', 1);
select tests.expect_error(tests.rename('api'), 'PT409', 'reserved');
select tests.expect_rows(tests.rename('ivan2'), 1);
select tests.expect_error(tests.rename('ivan3'), 'PT429', 'too often');
select tests.expect_error(tests.rename(null), 'PT429', 'too often');
select tests.expect_value('public.current_username(''ivan2'')', null); -- nothing was put on hold
select tests.expect_rows('update public.users set description = ''ho'' where id = auth.uid()', 1);
select tests.act('a6');
select tests.expect_rows(tests.rename('dana1'), 1);
select tests.act('a5');
select tests.later('29 days');
select tests.expect_error(tests.rename('ivan3'), 'PT429', 'too often');
select tests.later('1 day');
select tests.expect_rows(tests.rename(null), 1);
select tests.expect_rows(tests.rename('ivan3'), 1); -- a first name puts nothing on hold
select tests.expect_value('tests.used(''username_changes'')', '1,1');

-- Old counters ----------------------------------------------------------------------------

select tests.logout();
set constraints all immediate; -- or it would run at the end of this file
delete from public.rate_counters;
alter table public.rate_counters disable trigger clean_rate_counters;
insert into public.rate_counters
select 'commits_day', 'old' || n, now() - make_interval(secs => n), 1 from generate_series(1, 25) n;
insert into public.rate_counters values ('commits_day', 'current', now() + interval '1 second', 1);
alter table public.rate_counters enable trigger clean_rate_counters;
select public.check_rate('commits_day', 'new', 'm');
select tests.expect_rows('select 1 from public.rate_counters', 17); -- the oldest ten are gone
select public.check_rate('commits_day', 'new', 'm'); -- not a new row
select tests.expect_rows('select 1 from public.rate_counters', 17);
select public.check_rate('commits_day', 'new2', 'm');
select public.check_rate('commits_day', 'new3', 'm');
select tests.expect_value('(select string_agg(subject, '','' order by subject) from public.rate_counters)', 'current,new,new2,new3');

rollback;
