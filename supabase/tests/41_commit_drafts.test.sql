-- create_commit and live drafts, closed projects, and the announcement
begin;
\ir 40_collab_fixtures.sql

create function tests.f(path text, content text) returns jsonb language sql as
  $$ select jsonb_build_object('path', path, 'name', substring(path from '[^/]*$'), 'type', 'file', 'content', content) $$;
create function tests.moved(path text, content text) returns jsonb language sql as
  $$ select tests.f(path, null) || jsonb_build_object('blob_sha', tests.sha(content)) $$;
create function tests.d(path text) returns jsonb language sql as
  $$ select jsonb_build_object('path', path, 'name', substring(path from '[^/]*$'), 'type', 'dir') $$;
create function tests.gone(path text, type text default 'file') returns jsonb language sql as
  $$ select jsonb_build_object('path', path, 'name', substring(path from '[^/]*$'), 'type', type, 'is_deleted', true) $$;
create function tests.doc(path text, generation integer, seq bigint) returns jsonb language sql as
  $$ select jsonb_build_object('path', path, 'generation', generation, 'seq', seq) $$;
create function tests.commit(tree jsonb, docs jsonb default null, force boolean default false) returns uuid language sql as
  $$ select public.create_commit(tests.project(), 'm', tests.head(), tree, tests.changes(tests.project(), tree), docs, force) $$;
create function tests.commit_error(tree jsonb, docs jsonb default null, force boolean default false) returns text language sql as
  $$ select tests.error_of(format('select tests.commit(%L, %L, %L)', tree, docs, force)) $$;
-- "path:generation:base text" of the drafts in the last announcement
create function tests.announced() returns text language sql security definer as $$
  select (select string_agg(concat_ws(':', d ->> 'path', d ->> 'generation', b.content), ' ' order by n)
            from jsonb_array_elements(m.payload -> 'drafts') with ordinality x (d, n)
            left join public.blobs b on b.project_id = tests.project() and b.sha256 = d ->> 'baseBlobSha')
    from realtime.messages m where m.payload ->> 'commitId' = tests.head()::text $$;
create function tests.editors() returns text language sql as $$
  select string_agg(path || ':' || (select string_agg(e ->> 'name', ',') from jsonb_array_elements(editors) e), ' ')
    from public.collab_drafts(tests.project()) $$;
-- Moves src to lib
create function tests.rename_src() returns jsonb language sql as $$
  select jsonb_build_array(tests.gone('src', 'dir'), tests.gone('src/x'), tests.gone('src/y'),
                           tests.d('lib'), tests.moved('lib/x', 'x0'), tests.moved('lib/y', 'y1')) $$;

select tests.act('a3');
select tests.commit(jsonb_build_array(tests.f('b.txt', 'b0'), tests.d('src'), tests.f('src/x', 'x0'), tests.f('src/y', 'y0')));
select tests.expect_value('tests.announced()', null); -- no draft was affected

-- Clean drafts: listed ones live on, others end. Drafts of other files are left alone.
select tests.open('a.txt', 'A', 'secret text'), tests.open('b.txt', 'B', 'b0'), tests.open('src/x', 'X', 'x0');
select tests.commit(jsonb_build_array(tests.f('a.txt', 'a1'), tests.f('b.txt', 'b1')), jsonb_build_array(tests.doc('b.txt', 1, 0)));
select tests.expect_value('tests.announced()', 'a.txt:2:a1 b.txt:1:b1');
select tests.expect_value('tests.draft(''a.txt'')', null);
select tests.expect_value('tests.draft(''b.txt'')', '1|B|-|0|0|false');
select tests.expect_value('tests.open(''b.txt'') ->> ''baseBlobSha''', tests.sha('b1'));
select tests.expect_value('tests.draft(''src/x'')', '1|X|-|0|0|false');

-- After the end: the old generation is refused, an old seed too, and the next draft has a new number.
select tests.expect_value('tests.error_of(''select tests.push(''''a.txt'''', 1, ''''late'''')'')', 'PT409|stale generation|2');
select tests.expect_value('tests.error_of(''select tests.push(''''a.txt'''', 2, ''''early'''')'')', 'PT409|stale generation|2');
select tests.expect_value('tests.error_of(''select tests.open(''''a.txt'''', ''''A'''', ''''secret text'''')'')', 'PT409|seed is out of date');
select tests.expect_value('tests.show(tests.open(''a.txt'', ''A2'', ''a1''))', '2|A2|-|0|0|false');
select tests.expect_value('tests.push(''a.txt'', 2, ''one'')', '1/1');

-- Dirty and unlisted: refused with the paths, and nothing has changed.
select tests.push('b.txt', 1, 'b-one'), tests.push('b.txt', 1, 'b-two');
select tests.expect_value(
  'tests.commit_error(jsonb_build_array(tests.f(''b.txt'', ''mine''), tests.f(''a.txt'', ''mine''), tests.f(''src/x'', ''mine'')))',
  'PT409|file has unsaved live edits|["a.txt", "b.txt"]');
select tests.expect_value('tests.commit_error(jsonb_build_array(tests.f(''b.txt'', ''mine''), tests.f(''a.txt'', ''mine'')), jsonb_build_array(tests.doc(''a.txt'', 2, 1)))',
                          'PT409|file has unsaved live edits|["b.txt"]');
select tests.expect_value('tests.draft(''b.txt'')', '1|B|b-one,b-two|2|2|true');
select tests.expect_value('tests.draft(''src/x'')', '1|X|-|0|0|false');
-- Other files can be committed meanwhile.
select tests.commit(jsonb_build_array(tests.f('src/y', 'y1')));

-- Dirty and listed: clean if all of it was saved, else still dirty, by whoever made the rest.
select tests.act('a1');
select tests.push('b.txt', 1, 'b-three');
select tests.expect_value('tests.editors()', 'a.txt:wendy b.txt:olivia,wendy');
select tests.commit(jsonb_build_array(tests.f('b.txt', 'b2')), jsonb_build_array(tests.doc('b.txt', 1, 2)));
select tests.expect_value('tests.draft(''b.txt'')', '1|B|b-one,b-two,b-three|3|3|true');
select tests.expect_value('tests.editors()', 'a.txt:wendy b.txt:olivia');
select tests.commit(jsonb_build_array(tests.f('b.txt', 'b3')), jsonb_build_array(tests.doc('b.txt', 1, 3)));
select tests.expect_value('tests.draft(''b.txt'')', '1|B|b-one,b-two,b-three|3|3|false');
select tests.expect_value('tests.editors()', 'a.txt:wendy');
select tests.expect_value('tests.announced()', 'b.txt:1:b3');
-- Compacting changes nothing about that.
select public.collab_compact(tests.project(), 'b.txt', 1, tests.b64('B3'), 3);
select tests.expect_value('tests.draft(''b.txt'')', '1|B3|-|3|0|false');
select tests.expect_value('tests.push(''b.txt'', 1, ''b-four'')', '4/1');
select tests.expect_value('tests.draft(''b.txt'')', '1|B3|b-four|4|1|true');

-- Listed with another generation, or without a draft
select tests.expect_value(format('tests.commit_error(jsonb_build_array(tests.f(''a.txt'', ''m''), tests.f(''b.txt'', ''m''), tests.f(''src/y'', ''m'')), %L, %L)', docs, force),
                          'PT409|stale generation|' || paths)
  from (values (jsonb_build_array(tests.doc('a.txt', 1, 1), tests.doc('b.txt', 1, 4)), '["a.txt"]'),
               (jsonb_build_array(tests.doc('b.txt', 9, 0), tests.doc('a.txt', 3, 0)), '["a.txt", "b.txt"]'),
               (jsonb_build_array(tests.doc('src/y', 1, 0)), '["src/y"]')) t (docs, paths),
       unnest(array[false, true]) force;

-- Malformed lists
select tests.expect_error(format('select tests.commit(jsonb_build_array(tests.f(''a.txt'', ''m'')), %L)', docs), state, message)
  from (values
    ('{}', 'PT400', 'must be an array'),
    ('[{"path": "a.txt", "generation": 2}]', 'PT400', 'needs a path'),
    ('[{"path": "a.txt", "seq": 1}]', 'PT400', 'needs a path'),
    ('[{"generation": 2, "seq": 1}]', 'PT400', 'needs a path'),
    ('[{"path": "a.txt", "generation": 2, "seq": -1}]', 'PT400', 'needs a path'),
    ('[{"path": "a.txt", "generation": 2, "seq": 1}, {"path": "a.txt", "generation": 2, "seq": 1}]', 'PT400', 'each path once'),
    ('[{"path": "a.txt", "generation": 2, "seq": 2}]', 'PT400', 'does not exist yet'),
    ((select jsonb_agg(tests.doc('p' || n, 1, 0)) from generate_series(1, 501) n)::text, 'PT413', 'at most 500')
  ) t (docs, state, message);

-- Forced: the draft ends and its edits are gone.
select tests.commit(jsonb_build_array(tests.f('a.txt', 'a2')), null, true);
select tests.expect_value('tests.announced()', 'a.txt:3:a2');
select tests.expect_value('tests.draft(''a.txt'')', null);
select tests.expect_value('tests.editors()', 'b.txt:olivia');

-- Renaming and deleting a folder --------------------------------------------------

select tests.push('src/x', 1, 'x-one');
select tests.expect_value('tests.commit_error(tests.rename_src())', 'PT409|file has unsaved live edits|["src/x"]');
-- A draft can't follow its file. Listing it says that its edits, up to there, are in the commit.
select tests.expect_value('tests.commit_error(tests.rename_src(), jsonb_build_array(tests.doc(''src/x'', 1, 0)))',
                          'PT409|file has unsaved live edits|["src/x"]');
select tests.expect_value('tests.commit_error(tests.rename_src(), jsonb_build_array(tests.doc(''src/x'', 2, 1)))', 'PT409|stale generation|["src/x"]');
select tests.commit(tests.rename_src(), jsonb_build_array(tests.doc('src/x', 1, 1)));
select tests.expect_value('tests.announced()', 'src/x:2');
select tests.expect_value('tests.draft(''src/x'')', null);
select tests.expect_value('tests.error_of(''select tests.push(''''src/x'''', 1, ''''late'''')'')', 'PT409|stale generation|2');
-- There is no file any more to start a draft from.
select tests.expect_value('tests.error_of(''select tests.open(''''src/x'''', ''''X'''', ''''x0'''')'')', 'PT409|seed is out of date');
select tests.expect_value('tests.show(tests.open(''lib/x'', ''X'', ''x0''))', '1|X|-|0|0|false');

select tests.push('lib/x', 1, 'x-two');
select tests.expect_value('tests.commit_error(jsonb_build_array(tests.gone(''lib'', ''dir''), tests.gone(''lib/x''), tests.gone(''lib/y'')))',
                          'PT409|file has unsaved live edits|["lib/x"]');
select tests.commit(jsonb_build_array(tests.gone('lib', 'dir'), tests.gone('lib/x'), tests.gone('lib/y')), null, true);
select tests.expect_value('tests.announced()', 'lib/x:2');

-- The file comes back: the number goes on where it was. A file turning into a folder ends it too.
select tests.commit(jsonb_build_array(tests.f('lib/x', 'x0')));
select tests.expect_value('tests.show(tests.open(''lib/x'', ''X'', ''x0''))', '2|X|-|0|0|false');
select tests.commit(jsonb_build_array(tests.d('lib/x')), jsonb_build_array(tests.doc('lib/x', 2, 0)));
select tests.expect_value('tests.announced()', 'lib/x:3');

-- A listed file that the commit doesn't change is ignored.
select tests.commit(jsonb_build_array(tests.d('misc')), jsonb_build_array(tests.doc('b.txt', 1, 4), tests.doc('nowhere', 7, 7)));
select tests.expect_value('tests.draft(''b.txt'')', '1|B3|b-four|4|1|true');

-- A draft in another project with the same path is not affected.
select public.collab_open('00000000-0000-0000-0000-0000000000b2', 'a.txt', 'eA==', tests.sha('open text'));
select tests.commit(jsonb_build_array(tests.f('a.txt', 'a3')));
select tests.expect_value('public.collab_open(''00000000-0000-0000-0000-0000000000b2'', ''a.txt'') ->> ''generation''', '1');

-- Nothing is left behind by drafts that ended.
select tests.logout();
select tests.expect_value('(select string_agg(distinct path, '' '') from public.collab_updates)', 'b.txt');
select tests.expect_value('(select string_agg(distinct path, '' '') from public.collab_editors)', 'b.txt');

-- The announcement ------------------------------------------------------------

select tests.act('a3');
select tests.commit(jsonb_build_array(tests.f('b.txt', 'b4'), tests.f('new', '')), jsonb_build_array(tests.doc('b.txt', 1, 4)));
select tests.logout();
select tests.expect_value(
  '(select payload from realtime.messages where payload ->> ''commitId'' = tests.head()::text
      and event = ''commit-created'' and topic = ''repo:'' || tests.project() and private and extension = ''broadcast'')',
  jsonb_build_object('commitId', tests.head(), 'seq', (select seq from public.commits where id = tests.head()),
    'committer', '{"id": "00000000-0000-0000-0000-0000000000a3", "name": "wendy"}'::jsonb, 'paths', '["b.txt", "new"]'::jsonb,
    'drafts', jsonb_build_array(jsonb_build_object('path', 'b.txt', 'generation', 1, 'baseBlobSha', tests.sha('b4'))))::text);

-- Too long for one message
select tests.act('a3');
select tests.commit((select jsonb_agg(tests.d(n || repeat('x', 250) || '/' || repeat('y', 250))) from generate_series(1, 450) n));
select tests.logout();
select tests.expect_value(
  '(select concat_ws(''|'', payload ->> ''truncated'', payload ->> ''paths'', payload #>> ''{committer,name}'')
      from realtime.messages where payload ->> ''commitId'' = tests.head()::text)', 'true|[]|wendy');

-- A commit survives a broken or missing realtime.send.
set client_min_messages = error;
create or replace function realtime.send(payload jsonb, event text, topic text, private boolean default true)
returns void language plpgsql as $$ begin raise exception 'realtime is down'; end $$;
select tests.act('a3');
select tests.commit(jsonb_build_array(tests.f('a.txt', 'a4')));
select tests.expect_value('(select content from public.file_at_commit(tests.project(), ''a.txt''))', 'a4');
select tests.logout();
drop function realtime.send(jsonb, text, text, boolean);
select tests.act('a3');
select tests.commit(jsonb_build_array(tests.f('a.txt', 'a5')));
select tests.expect_value('(select content from public.file_at_commit(tests.project(), ''a.txt''))', 'a5');

-- Closed projects -------------------------------------------------------------

select tests.logout();
update public.projects set closed = true where id = tests.project();
select tests.act(who), tests.expect_error('select tests.commit(jsonb_build_array(tests.f(''a.txt'', ''m'')), null, true)', 'PT403', 'project is closed')
  from unnest(array['a1', 'a2', 'a3']) who;
select tests.act('a4');
select tests.expect_error('select tests.commit(jsonb_build_array(tests.f(''a.txt'', ''m'')))', 'PT403', 'no write access');
select tests.act('a7');
select tests.expect_error('select tests.commit(jsonb_build_array(tests.f(''a.txt'', ''m'')))', 'PT404', 'project not found');
select tests.logout();
update public.projects set closed = null where id = tests.project();
select tests.act('a3');
-- With the arguments of the old version, by name as the API does
select tests.expect_rows('select public.create_commit(p_project_id => tests.project(), p_message => ''m'', p_parent_commit_id => tests.head(),
                                                      p_tree => jsonb_build_array(tests.f(''a.txt'', ''m'')), p_changes => tests.changes(tests.project(), jsonb_build_array(tests.f(''a.txt'', ''m''))))', 1);
select tests.logout();
select tests.expect_rows('select 1 from pg_proc where proname = ''create_commit''', 1);

rollback;
