-- collab_open, collab_push, collab_compact, collab_drafts. The numbers are those of the
-- guarantees in docs/wave2-contract.md. Races between sessions can't be tested here.
begin;
\ir 40_collab_fixtures.sql

-- 1. Seeding ------------------------------------------------------------------

select tests.act('a3'); -- writer
select tests.expect_value('tests.open(''a.txt'')::text', null);
select tests.expect_value('tests.open(''nowhere.txt'')::text', null);
-- Only on top of the file at the head commit
select tests.expect_value(format('tests.error_of(%L)', q), 'PT409|seed is out of date')
  from unnest(array[
    'select tests.open(''a.txt'', ''seed'', ''older text'')',
    'select tests.open(''a.txt'', ''seed'')',
    'select tests.open(''nowhere.txt'', ''seed'')',
    'select tests.open(''nowhere.txt'', ''seed'', ''secret text'')',
    'select tests.open('''', ''seed'', ''secret text'')'
  ]) q;
select tests.expect_value('tests.open(''a.txt'')::text', null);

select tests.expect_value('tests.show(tests.open(''a.txt'', ''seed'', ''secret text''))', '1|seed|-|0|0|false');
-- The same call again, another seed, and an outdated seed all get the winner.
select tests.expect_value('tests.show(tests.open(''a.txt'', ''seed'', ''secret text''))', '1|seed|-|0|0|false');
select tests.act('a1');
select tests.expect_value('tests.show(tests.open(''a.txt'', ''other'', ''secret text''))', '1|seed|-|0|0|false');
select tests.expect_value('tests.show(tests.open(''a.txt'', ''other'', ''older text''))', '1|seed|-|0|0|false');
select tests.expect_value('tests.open(''a.txt'') ->> ''baseBlobSha''', tests.sha('secret text'));

-- A file from before blobs existed has no hash.
select tests.logout();
insert into public.file_tree (project_id, commit_id, commit_seq, path, name, type) values
  (tests.project(), tests.head(), 2, 'legacy', 'legacy', 'file'), (tests.project(), tests.head(), 2, 'dir', 'dir', 'dir');
select tests.act('a3');
select tests.expect_value('tests.error_of(''select tests.open(''''dir'''', ''''seed'''')'')', 'PT409|seed is out of date');
select tests.expect_value('tests.show(tests.open(''legacy'', ''old'', null))', '1|old|-|0|0|false');

-- 4, 6. Pushing ---------------------------------------------------------------

select tests.expect_value('tests.push(''a.txt'', 1, ''one'')', '1/1');
select tests.expect_value('tests.push(''a.txt'', 1, ''two'')', '2/2');
select tests.expect_value('tests.push(''a.txt'', 1, ''two'')', '3/3'); -- a repeat is stored like any other
select tests.act('a1');
select tests.expect_value('tests.push(''a.txt'', 1, ''thrée'')', '4/4');
select tests.expect_value('tests.draft(''a.txt'')', '1|seed|one,two,two,thrée|4|4|true');
select tests.expect_value('tests.draft(''legacy'')', '1|old|-|0|0|false');

-- 5. Only what is new
select tests.expect_value('tests.show(tests.open(''a.txt'', null, null, 1, 2))', '1|-|two,thrée|4|4|true');
select tests.expect_value('tests.show(tests.open(''a.txt'', null, null, 1, 0))', '1|-|one,two,two,thrée|4|4|true');
select tests.expect_value('tests.show(tests.open(''a.txt'', null, null, 1, 4))', '1|-|-|4|4|true');
select tests.expect_value('tests.show(tests.open(''a.txt'', null, null, 2, 4))', '1|seed|one,two,two,thrée|4|4|true');
select tests.expect_value('tests.show(tests.open(''a.txt'', null, null, 1, null))', '1|seed|one,two,two,thrée|4|4|true');

-- Any bytes, unchanged and on a single line, up to 2 MB
select tests.logout();
create temp table big as
  select decode(string_agg(lpad(to_hex((n::bigint * 7919 % 256)::int), 2, '0'), '' order by n), 'hex') as data from generate_series(1, 2097152) n;
grant select on big to authenticated;
select tests.act('a3');
select tests.expect_value(
  '(select public.collab_push(tests.project(), ''legacy'', 1, translate(encode(data, ''base64''), E''\n'', '''')) from big)',
  '{"seq": 1, "logLength": 64}');
select tests.expect_value(
  '(select u !~ ''\s'' and decode(u, ''base64'') = big.data from big, jsonb_array_elements_text(tests.open(''legacy'') -> ''updates'') u)', 'true');
select tests.expect_error('select public.collab_push(tests.project(), ''legacy'', 1, encode(data || ''x'', ''base64'')) from big', 'PT413', 'too large');
select tests.expect_error(format('select public.collab_push(tests.project(), ''a.txt'', 1, %L)', d), 'PT400', 'expected base64')
  from unnest(array[null, '', '***', 'abc']) d;
select tests.expect_error('select public.collab_open(tests.project(), ''README'', ''***'')', 'PT400', 'expected base64');
select tests.expect_error('select public.collab_compact(tests.project(), ''a.txt'', 1, null, 1)', 'PT400', 'expected base64');

-- 7. Compacting ---------------------------------------------------------------

select public.collab_compact(tests.project(), 'a.txt', 1, tests.b64('snap2'), 2);
select tests.expect_value('tests.draft(''a.txt'')', '1|snap2|two,thrée|4|2|true');
-- Ignored: not newer than the snapshot, or beyond the log
select public.collab_compact(tests.project(), 'a.txt', 1, tests.b64('bad'), n) from unnest(array[-1, 0, 1, 2, 5, null]) n;
select tests.expect_value('tests.draft(''a.txt'')', '1|snap2|two,thrée|4|2|true');
-- A client that is behind the snapshot gets it; one at or past it doesn't.
select tests.expect_value('tests.show(tests.open(''a.txt'', null, null, 1, 1))', '1|snap2|two,thrée|4|2|true');
select tests.expect_value('tests.show(tests.open(''a.txt'', null, null, 1, 2))', '1|-|two,thrée|4|2|true');
select tests.expect_value('tests.show(tests.open(''a.txt'', null, null, 1, 3))', '1|-|thrée|4|2|true');
select tests.expect_value('tests.push(''a.txt'', 1, ''five'')', '5/3');
select public.collab_compact(tests.project(), 'a.txt', 1, tests.b64('snap5'), 5);
select tests.expect_value('tests.draft(''a.txt'')', '1|snap5|-|5|0|true');
select tests.expect_value('tests.push(''a.txt'', 1, ''six'')', '6/1');
-- Large entries weigh more, and are taken off again.
select public.collab_compact(tests.project(), 'legacy', 1, tests.b64('all'), 1);
select tests.expect_value('tests.draft(''legacy'')', '1|all|-|1|0|true');

-- If nobody ever compacts, the log stops growing until somebody does.
select tests.logout();
update public.collab_docs set log_size = 1999 where path = 'a.txt';
select tests.act('a3');
select tests.expect_value('tests.push(''a.txt'', 1, ''seven'')', '7/2000');
select tests.expect_error('select tests.push(''a.txt'', 1, ''eight'')', 'PT429', 'has to be compacted');
select public.collab_compact(tests.project(), 'a.txt', 1, tests.b64('snap7'), 7);
select tests.expect_value('tests.push(''a.txt'', 1, ''eight'')', '8/1');

-- 3, 8. Stale generations -----------------------------------------------------

select tests.expect_value('tests.error_of(''select tests.push(''''a.txt'''', 2, ''''x'''')'')', 'PT409|stale generation|1');
select tests.expect_value('tests.error_of(''select tests.push(''''a.txt'''', null, ''''x'''')'')', 'PT409|stale generation|1');
select tests.expect_value('tests.error_of(''select public.collab_compact(tests.project(), ''''a.txt'''', 0, ''''eA=='''', 8)'')', 'PT409|stale generation|1');
select tests.expect_value('tests.error_of(''select tests.push(''''nowhere'''', 1, ''''x'''')'')', 'PT409|stale generation');

-- Who has uncommitted edits, latest editor first ------------------------------

select tests.logout();
update public.users set avatar = 'w.png' where name = 'wendy';
select tests.act('a4');
select tests.expect_value(
  '(select string_agg(path || '' '' || editors::text || (updated_at is not null), ''; '') from public.collab_drafts(tests.project()))',
  'a.txt [{"id": "00000000-0000-0000-0000-0000000000a3", "name": "wendy", "avatar": "w.png"}, '
  || '{"id": "00000000-0000-0000-0000-0000000000a1", "name": "olivia", "avatar": null}]true; '
  || 'legacy [{"id": "00000000-0000-0000-0000-0000000000a3", "name": "wendy", "avatar": "w.png"}]true');

-- Who may do what -------------------------------------------------------------

select tests.logout();
insert into public.projects (id, name, created_by, is_public, head_commit_id) values
  ('00000000-0000-0000-0000-0000000000b9', 'elsewhere', '00000000-0000-0000-0000-0000000000a7', false, null);

do $$
declare
  who     text;
  p_seed  text := 'select tests.open(''dir'', ''seed'')';
  p_push  text := 'select tests.push(''a.txt'', 1, ''hacked'')';
  p_pack  text := 'select public.collab_compact(tests.project(), ''a.txt'', 1, ''eA=='', 8)';
  p_reset text := 'select public.collab_reset(tests.project(), ''a.txt'', 1)';
  p_draft text := 'select * from public.collab_drafts(tests.project())';
  p_open  text := 'select tests.open(''a.txt'')';
  q       text;
  before  text;
begin
  perform tests.act('a1');
  before := tests.draft('a.txt');

  -- Reader: may look. With a draft, a seed doesn't matter; without one it is refused.
  perform tests.act('a4');
  perform tests.expect_value('tests.draft(''a.txt'')', before);
  perform tests.expect_value('tests.show(tests.open(''a.txt'', ''x'', ''secret text''))', before);
  foreach q in array array[p_seed, p_push, p_pack, p_reset] loop
    perform tests.expect_error(q, 'PT403', 'no write access');
  end loop;

  -- Invited, declined, stranger: the project doesn't exist.
  foreach who in array array['a5', 'a6', 'a7'] loop
    perform tests.act(who);
    foreach q in array array[p_open, p_seed, p_push, p_pack, p_reset, p_draft] loop
      perform tests.expect_error(q, 'PT404', 'project not found');
      perform tests.expect_error(replace(q, 'tests.project()', 'gen_random_uuid()'), 'PT404', 'project not found');
    end loop;
  end loop;

  perform tests.act('anon');
  perform tests.expect_error(p_open, 'PT404', 'project not found');
  perform tests.expect_error(p_draft, 'PT404', 'project not found');
  perform tests.expect_error(p_push, '42501', 'permission denied for function');
  perform tests.expect_error(p_pack, '42501', 'permission denied for function');

  -- A closed project can be read but not edited, not even by its owner.
  perform tests.logout();
  update public.projects set closed = true where id = tests.project();
  foreach who in array array['a1', 'a2', 'a3'] loop
    perform tests.act(who);
    perform tests.expect_value('tests.draft(''a.txt'')', before);
    foreach q in array array[p_seed, p_push, p_pack, p_reset] loop
      perform tests.expect_error(q, 'PT403', 'project is closed');
    end loop;
  end loop;
  perform tests.logout();
  update public.projects set closed = false where id = tests.project();
  perform tests.act('a2');
  perform tests.expect_value('tests.push(''a.txt'', 1, ''nine'')', '9/2');

  -- A removed member is out at once, and so is one who may only read from now on.
  perform tests.logout();
  update public.project_members set role = 'read' where user_id = '00000000-0000-0000-0000-0000000000a3';
  perform tests.act('a3');
  perform tests.expect_error(p_push, 'PT403', 'no write access');
  perform tests.logout();
  delete from public.project_members where user_id = '00000000-0000-0000-0000-0000000000a3';
  perform tests.act('a3');
  foreach q in array array[p_open, p_seed, p_push, p_pack, p_reset, p_draft] loop
    perform tests.expect_error(q, 'PT404', 'project not found');
  end loop;

  -- Public project: everyone reads, signed out as well; nobody but its owner writes.
  perform tests.act('a1');
  perform tests.expect_rows('select public.collab_open(''00000000-0000-0000-0000-0000000000b2'', ''a.txt'', ''eA=='', tests.sha(''open text''))', 1);
  perform tests.expect_rows('select public.collab_push(''00000000-0000-0000-0000-0000000000b2'', ''a.txt'', 1, ''eA=='')', 1);
  foreach who in array array['a3', 'a7', 'anon'] loop
    perform tests.act(who);
    perform tests.expect_value('public.collab_open(''00000000-0000-0000-0000-0000000000b2'', ''a.txt'') ->> ''seq''', '1');
    perform tests.expect_rows('select * from public.collab_drafts(''00000000-0000-0000-0000-0000000000b2'')', 1);
    if who <> 'anon' then
      perform tests.expect_error('select public.collab_push(''00000000-0000-0000-0000-0000000000b2'', ''a.txt'', 1, ''eA=='')', 'PT403', 'no write access');
    end if;
  end loop;
  perform tests.expect_error('select public.collab_open(''00000000-0000-0000-0000-0000000000b2'', ''b.txt'', ''eA=='')', 'PT401', 'not signed in');
end
$$;

-- No way around the functions -------------------------------------------------

do $$
declare
  who text;
  t   text;
  f   text;
begin
  foreach who in array array['anon', 'authenticated'] loop
    foreach t in array array['public.collab_docs', 'public.collab_updates', 'public.collab_editors'] loop
      if has_any_column_privilege(who, t, 'select, insert, update, references')
         or has_table_privilege(who, t, 'delete, truncate, trigger') then
        raise exception '% has access to %', who, t;
      end if;
    end loop;
    foreach f in array array['public.collab_check_write(uuid)', 'public.collab_decode(text, integer)', 'public.channel_project(text)',
                             'public.collab_state(uuid, text, integer, bigint)', 'public.collab_lock(uuid, text, integer)'] loop
      if has_function_privilege(who, f, 'execute') then
        raise exception '% can call %', who, f;
      end if;
    end loop;
  end loop;
end
$$;

-- Ending a draft that can't be read any more ----------------------------------

select tests.act('a1');
select tests.expect_value('tests.error_of(''select public.collab_reset(tests.project(), ''''a.txt'''', 0)'')', 'PT409|stale generation|1');
select tests.expect_rows('select public.collab_reset(tests.project(), ''a.txt'', 1)', 1);
select tests.expect_value('tests.open(''a.txt'')', null);
select tests.expect_value('tests.error_of(''select public.collab_reset(tests.project(), ''''a.txt'''', 1)'')', 'PT409|stale generation|2');
select tests.logout();
select tests.expect_value('(select count(*) from public.collab_updates where path = ''a.txt'' and project_id = tests.project()) + (select count(*) from public.collab_editors where path = ''a.txt'' and project_id = tests.project())', '0');
select tests.act('a1');
select tests.expect_value('tests.open(''a.txt'', ''again'', ''secret text'') ->> ''generation''', '2');
select tests.expect_value('tests.push(''a.txt'', 2, ''one'')', '1/1');

-- Everything goes with the project.
select tests.act('a1');
select tests.expect_rows('delete from public.projects', 2);
select tests.logout();
select tests.expect_value('(select count(*) from public.collab_docs) + (select count(*) from public.collab_updates) + (select count(*) from public.collab_editors)', '0');

rollback;
