-- Limits on live editing (0009).
begin;
\ir 40_collab_fixtures.sql

create function tests.limit_to(p_name text, p_max bigint) returns void language plpgsql security definer as $$
begin
  update public.limits set max = p_max where name = p_name;
  if not found then raise exception 'no limit %', p_name; end if;
end
$$;
create function tests.size(p_path text) returns text language sql security definer as $$
  select log_size || '/' || log_bytes || '/' || coalesce(size_steps::text, '-') from public.collab_docs
   where project_id = tests.project() and path = p_path
$$;
-- A push of this many bytes
create function tests.push_bytes(path text, size integer, gen integer default 1) returns text language sql as $$
  select format('select public.collab_push(tests.project(), %L, %s, %L)', path, gen, translate(encode(convert_to(repeat('x', size), 'UTF8'), 'base64'), E'\n', ''))
$$;
create function tests.compact(path text, content text, through bigint) returns text language sql as $$
  select format('select public.collab_compact(tests.project(), %L, 1, %L, %s)', path, tests.b64(content), through)
$$;
create function tests.commit(path text, docs text) returns text language sql as $$
  select format('select public.create_commit(tests.project(), ''m'', tests.head(), t, tests.changes(tests.project(), t), %2$L) from (select %1$L::jsonb) x (t)',
                jsonb_build_array(jsonb_build_object('path', path, 'name', path, 'type', 'file', 'content', 'text of ' || path)), docs)
$$;
grant execute on all functions in schema tests to anon, authenticated;

-- Three more files, all with the same text
insert into public.file_tree (project_id, commit_id, commit_seq, path, name, type, blob_sha)
select tests.project(), '00000000-0000-0000-0000-0000000000c2', 2, p, p, 'file', tests.sha('secret text') from unnest(array['b', 'c', 'd']) p;

-- How fast: per person and file ------------------------------------------------------

select tests.limit_to('live_edits_minute', 4);
select tests.act('a3');
select tests.open('a.txt', 'seed', 'secret text');
select tests.expect_value('tests.push(''a.txt'', 1, ''one'')', '1/1');
select tests.expect_rows(tests.push_bytes('a.txt', 32769), 1); -- counts twice
select tests.expect_value('tests.push(''a.txt'', 1, ''three'')', '3/4');
select tests.expect_error('select tests.push(''a.txt'', 1, ''four'')', 'PT429', 'too fast');
select tests.expect_error(tests.compact('a.txt', 'all', 3), 'PT429', 'too fast');
-- Refused means nothing was stored: the next number is 4, for someone else, who isn't slowed down.
select tests.act('a1');
select tests.expect_value('tests.push(''a.txt'', 1, ''four'')', '4/5');
select tests.act('a3');
select tests.open('b', 'seed', 'secret text');
select tests.expect_value('tests.push(''b'', 1, ''x'')', '1/1');
select tests.logout();
update public.collab_editors set used_until = used_until - interval '1 minute';
select tests.act('a3');
select tests.expect_value('tests.push(''a.txt'', 1, ''five'')', '5/6');
select tests.expect_value('tests.size(''a.txt'')', '6/' || 32769 + 3 + 5 + 4 + 4 || '/1');
-- Compacting counts too, and doesn't make an editor of someone who changed nothing.
select tests.act('a2');
select tests.expect_rows(tests.compact('a.txt', 'one to four', 4), 1);
select tests.expect_value('tests.size(''a.txt'')', '1/4/1');
select tests.expect_value('tests.draft(''a.txt'')', '1|one to four|five|5|1|true');
select tests.expect_value('(select jsonb_path_query_array(editors, ''$.name'') from public.collab_drafts(tests.project()) where path = ''a.txt'')',
                          '["wendy", "olivia"]');
-- An outdated compaction does nothing and costs nothing.
select tests.expect_rows(tests.compact('a.txt', 'late', 2), 1) from generate_series(1, 9);
select tests.limit_to('live_edits_minute', 1000000);

-- How many drafts ---------------------------------------------------------------------

select tests.act('a3');
select tests.limit_to('project_drafts', 3);
select tests.expect_rows('select tests.open(''c'', ''seed'', ''secret text'')', 1);
select tests.expect_error('select tests.open(''d'', ''seed'', ''secret text'')', 'PT413', 'Too many files of this project');
-- Open ones go on working, also when there are more than allowed by now.
select tests.limit_to('project_drafts', 1);
select tests.expect_value('tests.push(''c'', 1, ''x'')', '1/1');
select tests.expect_rows(tests.push_bytes('c', 70000), 1);
select tests.expect_rows('select tests.open(''c'', ''other'', ''secret text'')', 1);
-- Another project of another owner isn't affected.
select tests.act('a7');
select public.create_project('mine', '', false, 'hi') as mine \gset
select tests.expect_rows(format('select public.collab_open(%L, ''README.md'', ''eA=='', tests.sha(''hi''))', :'mine'), 1);
-- An owner's drafts count per project here.
select tests.act('a1');
select tests.expect_rows('select public.collab_open(''00000000-0000-0000-0000-0000000000b2'', ''a.txt'', ''eA=='', tests.sha(''open text''))', 1);

-- When it is full, drafts with nothing uncommitted make room once they were idle for a day.
select tests.logout();
select tests.limit_to('project_drafts', 3);
select tests.act('a3');
select tests.expect_rows(tests.commit('b', '[{"path": "b", "generation": 1, "seq": 1}]'), 1);
select tests.expect_error('select tests.open(''d'', ''seed'', ''secret text'')', 'PT413', 'Too many files of this project');
select tests.logout();
update public.collab_docs set opened_at = now() - interval '25 hours', edited_at = now() - interval '25 hours'; -- a.txt and c are dirty
select tests.act('a3');
select tests.expect_rows('select tests.open(''d'', ''seed'', ''secret text'')', 1);
select tests.expect_error('select tests.push(''b'', 1, ''late'')', 'PT409', 'stale generation');
select tests.expect_value('tests.draft(''b'')', null);
select tests.expect_value('tests.size(''b'')', '0/0/-');
select tests.expect_value('tests.draft(''a.txt'')', '1|one to four|five|5|1|true');
select tests.expect_value('(select count(*) from public.collab_drafts(tests.project()))', '2');
select tests.logout();
select tests.expect_rows('select 1 from public.collab_updates where path = ''b''', 0);
select tests.expect_rows('select 1 from public.collab_editors where path = ''b''', 0);

-- How large ----------------------------------------------------------------------------
-- Now a.txt: 1 step of 64 KB, c: 2, d: 1; and one step in b2.

select tests.limit_to('project_drafts', 100);
select tests.limit_to('project_draft_bytes', 5 * 65536);
select tests.act('a1');
select tests.expect_rows(tests.push_bytes('d', 65532), 1); -- with the seed exactly one step
select tests.expect_value('tests.size(''d'')', '2/65532/1');
select tests.expect_value('tests.push(''d'', 1, ''x'')', '2/3'); -- 5 steps
select tests.expect_rows(tests.push_bytes('d', 60000), 1);
select tests.expect_error(tests.push_bytes('d', 10000), 'PT413', 'live edits in this project take up too much');
select tests.expect_error('select tests.open(''b'', ''seed'', ''text of b'')', 'PT413', 'take up too much space');
-- Compacting helps, and is possible above the limit too.
select tests.limit_to('project_draft_bytes', 65536);
select tests.expect_rows(tests.compact('d', 'short', 3), 1);
select tests.expect_value('tests.size(''d'')', '0/0/1');
-- And so is committing, which keeps a draft that is listed and ends one whose file is deleted.
select tests.expect_rows(tests.commit('c', '[{"path": "c", "generation": 1, "seq": 2}]'), 1);
select tests.expect_rows('select public.create_commit(tests.project(), ''m'', tests.head(), ''[{"path": "c", "name": "c", "type": "file", "is_deleted": true}]'', ''[{"path": "c", "change_type": "deleted", "old_path": "c"}]'')', 1);
select tests.expect_value('tests.size(''c'')', '0/0/-');
select tests.expect_error(tests.push_bytes('d', 65536), 'PT413', 'take up too much space');

-- All projects of the owner: a.txt, d and the one in b2
select tests.limit_to('project_draft_bytes', 100 * 65536);
select tests.limit_to('owner_draft_bytes', 4 * 65536);
select tests.expect_rows(tests.push_bytes('d', 65536), 1);
-- The one in b2 was idle and has nothing uncommitted, so it makes room for one.
select tests.expect_rows('select tests.open(''b'', ''seed'', ''text of b'')', 1);
select tests.expect_value('public.collab_open(''00000000-0000-0000-0000-0000000000b2'', ''a.txt'')', null);
select tests.expect_error('select public.collab_open(''00000000-0000-0000-0000-0000000000b2'', ''a.txt'', ''eA=='', tests.sha(''open text''))', 'PT413', 'projects of this owner');
select tests.expect_error(tests.push_bytes('a.txt', 65536), 'PT413', 'projects of this owner');
select tests.act('a7');
select tests.expect_rows(format('select public.collab_push(%L, ''README.md'', 1, %L)', :'mine', tests.b64(repeat('x', 200000))), 1);

rollback;
