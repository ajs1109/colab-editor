-- Who may receive and send on which realtime channel. Like Realtime itself, this sets
-- realtime.topic() and then inserts and selects made-up rows.
begin;
\ir 40_collab_fixtures.sql

insert into realtime.messages (topic, extension) values ('probe', 'broadcast'), ('probe', 'presence'), ('probe', 'postgres_changes');

-- Of "receive broadcast", "receive presence", "send broadcast", "send presence": which are allowed, e.g. "rb rp sb sp"
create function tests.access(topic text) returns text language plpgsql as $$
declare
  v_result text[];
  e        text;
begin
  perform set_config('realtime.topic', topic, true);
  select array_agg('r' || left(m.extension, 1) || case when m.extension like 'postgres%' then '!' else '' end order by m.extension)
    into v_result from realtime.messages m;
  foreach e in array array['broadcast', 'presence', 'postgres_changes'] loop
    begin
      insert into realtime.messages (topic, extension) values ('probe', e);
      v_result := v_result || ('s' || left(e, 1) || case when e like 'postgres%' then '!' else '' end);
      raise exception 'undo' using errcode = 'P0099';
    exception when insufficient_privilege then
      null;
    when sqlstate 'P0099' then
      null;
    end;
  end loop;
  return coalesce(array_to_string(v_result, ' '), '');
end
$$;
create function tests.check_access(who text, topic text, expected text) returns void language plpgsql as $$
begin
  perform tests.act(who);
  if tests.access(topic) <> expected then
    raise exception '% on %: expected "%", got "%"', who, topic, expected, tests.access(topic);
  end if;
  perform tests.logout();
end
$$;

create function tests.doc_topic(project text) returns text language sql as
  $$ select 'doc:00000000-0000-0000-0000-0000000000' || project || ':' || tests.sha('a.txt') $$;
create function tests.repo_topic(project text) returns text language sql as
  $$ select 'repo:00000000-0000-0000-0000-0000000000' || project $$;

create temp table expected (who text, project text, doc text, repo text);
insert into expected values
  -- private
  ('a1',   'b1', 'rb rp sb sp', 'rb rp sp'),  -- owner
  ('a2',   'b1', 'rb rp sb sp', 'rb rp sp'),  -- admin
  ('a3',   'b1', 'rb rp sb sp', 'rb rp sp'),  -- writer
  ('a4',   'b1', 'rb rp sp',    'rb rp sp'),  -- reader
  ('a5',   'b1', '', ''), ('a6', 'b1', '', ''), ('a7', 'b1', '', ''), ('anon', 'b1', '', ''),
  -- public
  ('a1',   'b2', 'rb rp sb sp', 'rb rp sp'),
  ('a7',   'b2', 'rb rp sp',    'rb rp sp'),
  ('anon', 'b2', 'rb rp',       'rb rp'),
  -- no such project
  ('a1',   'b7', '', ''), ('anon', 'b7', '', '');
select tests.check_access(who, tests.doc_topic(project), doc), tests.check_access(who, tests.repo_topic(project), repo) from expected;

-- Closed: nobody can send edits, the rest stays.
update public.projects set closed = true;
select tests.check_access(who, tests.doc_topic(project), replace(doc, ' sb', '')), tests.check_access(who, tests.repo_topic(project), repo) from expected;
update public.projects set closed = null;

-- Removed member
delete from public.project_members where user_id = '00000000-0000-0000-0000-0000000000a3';
select tests.check_access('a3', tests.doc_topic('b1'), ''), tests.check_access('a3', tests.repo_topic('b1'), '');

-- Malformed names are denied, without an error, even to the owner.
select tests.check_access(who, topic, '')
  from unnest(array['a1', 'anon']) who,
       unnest(array[
         '', ' ', 'doc', 'doc:', 'doc::', 'repo', 'repo:', 'x', 'lobby', '%', 'doc:%', 'repo:null',
         'repo:not-a-uuid', 'doc:not-a-uuid:' || tests.sha('a.txt'),
         'doc:00000000-0000-0000-0000-0000000000b2',
         'doc:00000000-0000-0000-0000-0000000000b2:',
         'doc:00000000-0000-0000-0000-0000000000b2:a.txt',
         'doc:00000000-0000-0000-0000-0000000000b2:' || upper(tests.sha('a.txt')),
         'doc:00000000-0000-0000-0000-0000000000b2:' || left(tests.sha('a.txt'), 63),
         tests.doc_topic('b2') || '0', tests.doc_topic('b2') || ':x', tests.doc_topic('b2') || E'\n', ' ' || tests.doc_topic('b2'),
         upper(tests.doc_topic('b2')), 'x' || tests.repo_topic('b2'), tests.repo_topic('b2') || ':x', tests.repo_topic('b2') || E'\n',
         'repo:00000000-0000-0000-0000-0000000000B2', 'repo:{00000000-0000-0000-0000-0000000000b2}',
         'repo:000000000000000000000000000000b2', 'realtime:' || tests.repo_topic('b2'), 'REPO:00000000-0000-0000-0000-0000000000b2'
       ]) topic;
select set_config('realtime.topic', null, true);
select tests.act('a1');
select tests.expect_rows('select 1 from realtime.messages', 0);

-- The helpers run once per statement, not per row.
select tests.logout();
insert into realtime.messages (topic, extension) select 'probe', 'broadcast' from generate_series(1, 1000);
create function tests.scan_plan() returns text language plpgsql as $$
declare
  v_plan json;
begin
  execute 'explain (analyze, timing off, format json) select * from realtime.messages' into v_plan;
  return v_plan::text;
end
$$;
select tests.act('a3'), set_config('realtime.topic', tests.repo_topic('b2'), true);
select tests.expect_rows('select 1 from realtime.messages', 1002);
select tests.expect_value('tests.scan_plan() ~ ''"InitPlan"'' and tests.scan_plan() !~ ''"SubPlan"''', 'true');

rollback;
