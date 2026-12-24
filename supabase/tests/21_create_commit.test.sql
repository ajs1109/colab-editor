-- create_commit: what it stores, who may call it, bad input, limits, atomicity
begin;
\ir 10_fixtures.sql

-- The fixtures write files the old way, after the backfill of 0004 has run.
insert into public.blobs (project_id, sha256, size, content)
select project_id, encode(sha256(convert_to(content, 'UTF8')), 'hex'), octet_length(content), content from public.file_tree;
update public.file_tree set blob_sha = encode(sha256(convert_to(content, 'UTF8')), 'hex');

create function tests.sha(content text) returns text language sql as
  $$ select encode(sha256(convert_to(content, 'UTF8')), 'hex') $$;
create function tests.project() returns uuid language sql as
  $$ select '00000000-0000-0000-0000-0000000000b1'::uuid $$;
create function tests.head() returns uuid language sql security definer as
  $$ select head_commit_id from public.projects where id = tests.project() $$;
-- Rows for p_tree
create function tests.f(path text, content text) returns jsonb language sql as
  $$ select jsonb_build_object('path', path, 'name', substring(path from '[^/]*$'), 'type', 'file', 'content', content) $$;
create function tests.d(path text) returns jsonb language sql as
  $$ select jsonb_build_object('path', path, 'name', substring(path from '[^/]*$'), 'type', 'dir') $$;
create function tests.gone(path text, type text default 'file') returns jsonb language sql as
  $$ select jsonb_build_object('path', path, 'name', substring(path from '[^/]*$'), 'type', type, 'is_deleted', true) $$;
create function tests.commit(tree jsonb, changes jsonb default null) returns uuid language sql as
  $$ select public.create_commit(tests.project(), 'm', tests.head(), tree, coalesce(changes, tests.changes(tests.project(), tree))) $$;
-- A commit that must fail
create function tests.bad(tree jsonb, changes jsonb, state text, message text) returns void language sql as
  $$ select tests.expect_error(format('select tests.commit(%L, %L)', tree, changes), state, message) $$;
create function tests.live() returns text language sql as
  $$ select string_agg(type || ':' || path, ' ' order by path collate "C") from public.files_at_commit(tests.project()) $$;

-- What is stored --------------------------------------------------------------

select tests.login_as('00000000-0000-0000-0000-0000000000a3'); -- writer
select set_config('t.old', tests.head()::text, true);
select set_config('t.new', tests.commit(
  jsonb_build_array(
    tests.f('a.txt', 'é') || '{"size": 999, "extension": "exe", "mime_type": "text/x"}',
    tests.d('src'), tests.f('src/Makefile', 'é')),
  '[{"path": "a.txt", "change_type": "modified", "old_path": "a.txt", "new_path": "a.txt", "additions": 1, "deletions": 1,
     "file_id": "00000000-0000-0000-0000-0000000000d3", "old_blob_sha": "x", "new_blob_sha": "x"},
    {"path": "src/Makefile", "change_type": "added", "new_path": "src/Makefile", "additions": 1, "deletions": -5}]')::text, true);
select tests.logout();

do $$
declare
  c public.commits;
  n uuid := current_setting('t.new')::uuid;
begin
  select * into strict c from public.commits where id = n;
  if (c.project_id, c.message, c.committer_id, c.parent_commit_id, c.seq)
     is distinct from (tests.project(), 'm', '00000000-0000-0000-0000-0000000000a3'::uuid, current_setting('t.old')::uuid, 3::bigint)
     or tests.head() <> n then
    raise exception 'unexpected commit %', c;
  end if;
  -- Size and extension come from the server; the same text is stored once.
  perform tests.expect_value(
    'select string_agg(concat_ws(''|'', path, name, type, size, extension, mime_type, commit_seq, blob_sha = tests.sha(''é''), content), '' '' order by path)
       from public.file_tree where commit_id = ''' || n || '''',
    'a.txt|a.txt|file|2|txt|text/x|3|t src|src|dir|0|3 src/Makefile|Makefile|file|2|text/plain|3|t');
  perform tests.expect_value('select count(*) from public.blobs where project_id = tests.project()', '2');
  -- File ids and hashes are resolved, not taken from the input.
  perform tests.expect_value(
    'select string_agg(concat_ws(''|'', f.path, ch.change_type, ch.old_path, ch.new_path, ch.old_blob_sha = tests.sha(''secret text''),
                       ch.new_blob_sha = tests.sha(''é''), ch.additions, ch.deletions, ch.old_content, ch.new_content), '' '' order by f.path)
       from public.file_changes ch join public.file_tree f on f.id = ch.file_id and f.commit_id = ch.commit_id
      where ch.commit_id = ''' || n || '''',
    'a.txt|modified|a.txt|a.txt|t|t|1|1 src/Makefile|added|src/Makefile|t|1|0');
end
$$;

-- Rename by hash, and delete. Every change points at a file_tree row, deletions at the tombstone.
select tests.login_as('00000000-0000-0000-0000-0000000000a3');
select tests.commit(
  jsonb_build_array(tests.gone('a.txt'), tests.gone('src/Makefile'), tests.gone('src', 'dir'),
    '{"path": "b.txt", "name": "b.txt", "type": "file"}'::jsonb || jsonb_build_object('blob_sha', tests.sha('é'))),
  '[{"path": "b.txt", "change_type": "renamed", "old_path": "a.txt", "new_path": "b.txt"},
    {"path": "src/Makefile", "change_type": "deleted", "old_path": "src/Makefile", "deletions": 1}]');
select tests.expect_value('tests.live()', 'file:b.txt');
select tests.expect_value('select content from public.file_at_commit(tests.project(), ''b.txt'')', 'é');
select tests.expect_value(
  'select string_agg(concat_ws(''|'', ch.change_type, f.path, f.is_deleted, ch.old_blob_sha = tests.sha(''é''), ch.new_blob_sha = tests.sha(''é'')), '' '' order by f.path)
     from public.file_changes ch join public.file_tree f on f.id = ch.file_id where ch.commit_id = tests.head()',
  'renamed|b.txt|f|t|t deleted|src/Makefile|t|t');

-- A file and a folder can swap roles in one commit.
select tests.commit(jsonb_build_array(tests.d('b.txt'), tests.f('b.txt/x', '1')),
  '[{"path": "b.txt", "change_type": "deleted", "old_path": "b.txt"}, {"path": "b.txt/x", "change_type": "added", "new_path": "b.txt/x"}]');
select tests.expect_value('tests.live()', 'dir:b.txt file:b.txt/x');
select tests.commit(jsonb_build_array(tests.gone('b.txt/x'), tests.f('b.txt', '2')));
select tests.expect_value('tests.live()', 'file:b.txt');

-- The message has a default.
select public.create_commit(tests.project(), '  ', tests.head(), jsonb_build_array(tests.d('d')), null);
select tests.expect_value('select message from public.commits where id = tests.head()', 'Update files');

-- Who may commit --------------------------------------------------------------

do $$
declare
  who text;
  q   text := format('select public.create_commit(%L, ''m'', %L, %L, ''[]'')', tests.project(), tests.head(), jsonb_build_array(tests.f('x', '')));
  q2  text := 'select public.create_commit(''00000000-0000-0000-0000-0000000000b2'', ''m'', ''00000000-0000-0000-0000-0000000000c3'', '
              || quote_literal(jsonb_build_array(tests.f('x', ''))) || ', ''[]'')';
begin
  foreach who in array array['a5', 'a6', 'a7'] loop -- invited, declined, stranger
    perform tests.login_as(('00000000-0000-0000-0000-0000000000' || who)::uuid);
    perform tests.expect_error(q, 'PT404', 'project not found');
    perform tests.expect_error(q2, 'PT403', 'no write access');
  end loop;
  perform tests.login_as('00000000-0000-0000-0000-0000000000a4'); -- reader
  perform tests.expect_error(q, 'PT403', 'no write access');
  perform tests.expect_error(replace(q, tests.project()::text, gen_random_uuid()::text), 'PT404', 'project not found');
  perform tests.login_anon();
  perform tests.expect_error(q, '42501', 'permission denied for function');
  perform tests.logout();
  perform tests.expect_error(q, 'PT401', 'not signed in');

  foreach who in array array['a1', 'a2'] loop -- owner without a membership row, admin
    perform tests.login_as(('00000000-0000-0000-0000-0000000000' || who)::uuid);
    perform tests.commit(jsonb_build_array(tests.d('by-' || who)));
  end loop;

  -- A removed member loses access at once.
  perform tests.expect_rows('delete from public.project_members where user_id = ''00000000-0000-0000-0000-0000000000a3''', 1);
  perform tests.login_as('00000000-0000-0000-0000-0000000000a3');
  perform tests.expect_error(q, 'PT404', 'project not found');
end
$$;

-- Parent ----------------------------------------------------------------------

select tests.login_as('00000000-0000-0000-0000-0000000000a1');
select tests.expect_error(format('select public.create_commit(tests.project(), ''m'', %s, jsonb_build_array(tests.d(''x'')), ''[]'')', p),
                          'PT409', 'stale parent commit')
  from unnest(array['null', '''00000000-0000-0000-0000-0000000000c1''', '''00000000-0000-0000-0000-0000000000c3''', 'gen_random_uuid()']) p;

-- A project without any commit takes null as the parent.
select tests.logout();
insert into public.projects (id, name, created_by) values
  ('00000000-0000-0000-0000-0000000000b3', 'blank', '00000000-0000-0000-0000-0000000000a1');
select tests.login_as('00000000-0000-0000-0000-0000000000a1');
select tests.expect_rows('select public.create_commit(''00000000-0000-0000-0000-0000000000b3'', ''m'', null, jsonb_build_array(tests.d(''x'')), ''[]'')', 1);
select tests.expect_value('select seq from public.commits where project_id = ''00000000-0000-0000-0000-0000000000b3''', '1');

select tests.commit(jsonb_build_array(tests.d('p'), tests.d('p/q'), tests.f('p/q/r', '')));

-- Bad input -------------------------------------------------------------------
-- From here on nothing may be stored; checked at the end.

select tests.logout();
create temp table before_errors as
  select (select count(*) from public.commits) as commits, (select count(*) from public.file_tree) as files,
         (select count(*) from public.file_changes) as changes, (select count(*) from public.blobs) as blobs,
         tests.head() as head;
select tests.login_as('00000000-0000-0000-0000-0000000000a1');

-- Another project's hash gives the same error as one that doesn't exist anywhere.
select tests.bad(jsonb_build_array('{"path": "x", "name": "x", "type": "file"}'::jsonb || jsonb_build_object('blob_sha', s)),
                 '[]', 'PT422', 'unknown blob_sha for "x"')
  from unnest(array[tests.sha('open text'), tests.sha('nowhere'), '']) s;

select tests.bad(tree, '[]', state, message)
  from (values
    (null::jsonb, 'PT400', 'must be arrays'),
    ('{}', 'PT400', 'must be arrays'),
    ('[]', 'PT400', 'no changes'),
    (jsonb_build_array(tests.f('src/x', '') || '{"name": "y"}'), 'PT422', 'name does not match'),
    (jsonb_build_array(tests.f('src/x', '') || '{"name": "src/x"}'), 'PT422', 'name does not match'),
    (jsonb_build_array(tests.f('x', '') - 'name'), 'PT422', 'name does not match'),
    (jsonb_build_array(tests.f('x', '') || '{"type": "link"}'), 'PT422', 'invalid type'),
    (jsonb_build_array(tests.f('x', '') - 'type'), 'PT422', 'invalid type'),
    (jsonb_build_array(tests.f('x', '') || jsonb_build_object('mime_type', repeat('x', 256))), 'PT422', 'invalid mime type'),
    (jsonb_build_array(tests.f('x', '1'), tests.f('x', '2')), 'PT422', 'appears twice'),
    (jsonb_build_array(tests.f('x', '1'), tests.gone('x')), 'PT422', 'appears twice'),
    (jsonb_build_array(tests.f('x', '') - 'content'), 'PT422', 'needs either'),
    (jsonb_build_array(tests.f('x', '') || jsonb_build_object('blob_sha', tests.sha('é'))), 'PT422', 'needs either'),
    (jsonb_build_array(tests.d('x') || '{"content": ""}'), 'PT422', 'only a live file'),
    (jsonb_build_array(tests.gone('b.txt') || '{"content": ""}'), 'PT422', 'only a live file'),
    -- Inside a file: an existing one, one from this commit, further up
    (jsonb_build_array(tests.f('b.txt/x', '')), 'PT422', 'inside "b.txt", which is a file'),
    (jsonb_build_array(tests.f('x', ''), tests.f('x/y', '')), 'PT422', 'inside "x", which is a file'),
    (jsonb_build_array(tests.d('b.txt/x'), tests.f('b.txt/x/y', '')), 'PT422', 'inside "b.txt", which is a file'),
    -- A folder becomes a file while something is left in it
    (jsonb_build_array(tests.f('p', '')), 'PT422', 'inside "p", which is a file'),
    (jsonb_build_array(tests.f('p', ''), tests.gone('p/q', 'dir')), 'PT422', '"p/q/r" can''t be inside "p"')
  ) t (tree, state, message);

-- Changes that contradict the tree or the parent commit
select tests.bad(jsonb_build_array(tests.f('b.txt', 'new'), tests.f('n', ''), tests.d('dir'), tests.gone('d', 'dir')), changes, 'PT422', 'inconsistent change')
  from unnest(array[
    '[{"path": "other", "change_type": "added", "new_path": "other"}]',
    '[{"change_type": "added", "new_path": "n"}]',
    '[{"path": "n", "new_path": "n"}]',
    '[{"path": "n", "change_type": "moved", "new_path": "n"}]',
    '[{"path": "n", "change_type": "added"}]',
    '[{"path": "n", "change_type": "added", "new_path": "b.txt"}]',
    '[{"path": "n", "change_type": "added", "old_path": "b.txt", "new_path": "n"}]',
    '[{"path": "n", "change_type": "modified", "old_path": "n", "new_path": "n"}]',
    '[{"path": "n", "change_type": "renamed", "old_path": "nowhere", "new_path": "n"}]',
    '[{"path": "n", "change_type": "renamed", "new_path": "n"}]',
    '[{"path": "b.txt", "change_type": "added", "new_path": "b.txt"}]',
    '[{"path": "b.txt", "change_type": "deleted", "old_path": "b.txt"}]',
    '[{"path": "dir", "change_type": "added", "new_path": "dir"}]',
    '[{"path": "d", "change_type": "deleted", "old_path": "d"}]',
    '[{"path": "n", "change_type": "added", "new_path": "n"}, {"path": "n", "change_type": "added", "new_path": "n"}]'
  ]::jsonb[]) changes;

-- Paths
select tests.bad(jsonb_build_array(tests.f(p, '')), '[]', 'PT422', 'path')
  from unnest(array[
    '', '/', '/a', 'a/', 'a//b', '.', '..', 'a/./b', 'a/../b', '../a', 'a\b', E'a\nb', E'a\u0001', E'a\u007f', E'a\u0085b',
    repeat('é', 128),                                -- segment of 256 bytes
    repeat(repeat('é', 127) || '/', 4) || 'abcde'    -- 1025 bytes
  ]) p;
select tests.bad(jsonb_build_array(tests.f('x', '') - 'path'), '[]', 'PT422', 'invalid path');
-- Deletions are checked too.
select tests.bad(jsonb_build_array(tests.gone('../a')), '[]', 'PT422', 'invalid path');

-- Just over the limits
select tests.bad(jsonb_build_array(tests.f('x', repeat('é', 524288) || 'x')), '[]', 'PT413', 'larger than 1 MB');
select tests.bad((select jsonb_agg(tests.f('x' || n, repeat('é', 524288))) from generate_series(1, 4) n) || tests.f('y', 'x'),
                 '[]', 'PT413', 'at most 4 MB');
select tests.bad((select jsonb_agg(tests.d('x' || n)) from generate_series(1, 501) n), '[]', 'PT413', 'at most 500');
select tests.bad(jsonb_build_array(tests.d('x')), (select jsonb_agg('{}'::jsonb) from generate_series(1, 501)), 'PT413', 'at most 500');
select tests.expect_error('select public.create_commit(tests.project(), repeat(''é'', 32768) || ''x'', tests.head(), jsonb_build_array(tests.d(''x'')), ''[]'')',
                          'PT413', 'message');

-- Nothing may change without being listed.
select tests.bad(jsonb_build_array(tests.f('new', 'n')), '[]', 'PT422', 'does not mention "new"');
select tests.bad(jsonb_build_array(tests.f('b.txt', 'changed')), '[]', 'PT422', 'does not mention "b.txt"');
select tests.bad(jsonb_build_array(tests.gone('b.txt')), '[]', 'PT422', 'does not mention "b.txt"');
select tests.bad(jsonb_build_array(tests.f('b.txt', 'changed'), tests.f('new', 'n')),
                 '[{"path": "b.txt", "change_type": "modified", "old_path": "b.txt", "new_path": "b.txt"}]', 'PT422', 'does not mention "new"');
-- A renamed file is gone from its old path.
select tests.bad(jsonb_build_array(tests.f('c.txt', 'c')),
                 '[{"path": "c.txt", "change_type": "renamed", "old_path": "b.txt", "new_path": "c.txt"}]', 'PT422', 'inconsistent change for "c.txt"');
select tests.bad(jsonb_build_array(tests.d(repeat('a/', 50) || 'a')), '[]', 'PT422', 'more than 50 levels');

-- The last step fails: everything before it is undone. The other failures above count as well.
select tests.bad(jsonb_build_array(tests.f('n', 'text never stored')),
                 '[{"path": "n", "change_type": "added", "new_path": "n"}, {"path": "zz", "change_type": "added", "new_path": "zz"}]',
                 'PT422', 'inconsistent change for "zz"');
select tests.logout();
select tests.expect_rows(
  'select * from before_errors where (commits, files, changes, blobs, head) is not distinct from
     ((select count(*) from public.commits), (select count(*) from public.file_tree),
      (select count(*) from public.file_changes), (select count(*) from public.blobs), tests.head())', 1);

-- Exactly at the limits ---------------------------------------------------------

select tests.login_as('00000000-0000-0000-0000-0000000000a1');
select tests.commit((select jsonb_agg(tests.f('x' || n, repeat('é', 524288 - n) || repeat('x', 2 * n))) from generate_series(1, 4) n));
-- Reusing blobs doesn't count towards the 4 MB.
select tests.commit((select jsonb_agg(jsonb_build_object('path', 'copy' || f.path, 'name', 'copy' || f.path, 'type', 'file', 'blob_sha', f.blob_sha))
                       from public.files_at_commit(tests.project()) f where f.path like 'x_') || tests.f('more', repeat('x', 1048576)));
select tests.commit((select jsonb_agg(tests.d('many' || n)) from generate_series(1, 500) n));
select tests.commit(jsonb_build_array(tests.f(p, ''))) from unnest(array[
  repeat('é', 127) || 'x',                          -- segment of 255 bytes
  repeat(repeat('é', 127) || '/', 4) || 'abcd',     -- 1024 bytes
  '...', '.env', ' spaced name ', 'ünï/😀', 'a%b?#''"']) p;
select tests.commit(jsonb_build_array(tests.d(repeat('a/', 49) || 'a'))); -- 50 levels
-- What doesn't change need not be listed.
select tests.commit(jsonb_build_array(tests.f('.env', ''), tests.gone('never there'), tests.gone('x', 'dir')), '[]');
select tests.expect_rows('select public.create_commit(tests.project(), repeat(''é'', 32768), tests.head(), jsonb_build_array(tests.d(''x'')), ''[]'')', 1);

rollback;
