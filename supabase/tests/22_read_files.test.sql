-- files_at_commit, file_at_commit and blobs: history, and who sees what
begin;
\ir 10_fixtures.sql

-- private: a.txt is replaced, then deleted, then back; old.txt has no known content
insert into public.commits (id, project_id, message, seq) values
  ('00000000-0000-0000-0000-0000000000c4', '00000000-0000-0000-0000-0000000000b1', 'three', 3),
  ('00000000-0000-0000-0000-0000000000c5', '00000000-0000-0000-0000-0000000000b1', 'four', 4);
insert into public.file_tree (project_id, commit_id, commit_seq, path, name, type, is_deleted, blob_sha, size) values
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000c2', 2, 'a.txt', 'a.txt', 'file', false, 'h2', 2),
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000c2', 2, 'old.txt', 'old.txt', 'file', false, null, 0),
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000c4', 3, 'a.txt', 'a.txt', 'file', true, null, 0),
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000c5', 4, 'a.txt', 'a.txt', 'file', false, 'h4', 4),
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000c5', 4, 'dir', 'dir', 'dir', false, null, 0);
update public.projects set head_commit_id = '00000000-0000-0000-0000-0000000000c5' where id = '00000000-0000-0000-0000-0000000000b1';
-- The public project has a blob with the same hash but other content.
insert into public.blobs (project_id, sha256, size, content) values
  ('00000000-0000-0000-0000-0000000000b1', 'h2', 2, 'v2'),
  ('00000000-0000-0000-0000-0000000000b1', 'h4', 4, 'v4'),
  ('00000000-0000-0000-0000-0000000000b2', 'h2', 2, 'public');

create function tests.list(commit_no text) returns text language sql as $$
  select string_agg(concat_ws('|', path, type, size, blob_sha), ' ' order by path)
    from public.files_at_commit('00000000-0000-0000-0000-0000000000b1', ('00000000-0000-0000-0000-0000000000' || commit_no)::uuid) $$;
create function tests.text_of(file text, commit_no text) returns text language sql as $$
  select concat_ws('|', content, right(commit_id::text, 2))
    from public.file_at_commit('00000000-0000-0000-0000-0000000000b1', file, ('00000000-0000-0000-0000-0000000000' || commit_no)::uuid) $$;

do $$
declare
  who text;
begin
  foreach who in array array['a1', 'a2', 'a3', 'a4'] loop
    perform tests.login_as(('00000000-0000-0000-0000-0000000000' || who)::uuid);
    perform tests.expect_value('tests.list(''c1'')', 'a.txt|file|0');
    perform tests.expect_value('tests.list(''c2'')', 'a.txt|file|2|h2 old.txt|file|0');
    perform tests.expect_value('tests.list(''c4'')', 'old.txt|file|0');
    perform tests.expect_value('tests.list(''c5'')', 'a.txt|file|4|h4 dir|dir|0 old.txt|file|0');
    perform tests.expect_value('tests.list(null)', 'a.txt|file|4|h4 dir|dir|0 old.txt|file|0');
    perform tests.expect_value('tests.text_of(''a.txt'', ''c2'')', 'v2|c2');
    perform tests.expect_value('tests.text_of(''a.txt'', ''c4'')', null);
    perform tests.expect_value('tests.text_of(''a.txt'', null)', 'v4|c5');
    perform tests.expect_value('tests.text_of(''old.txt'', null)', 'c5');
    perform tests.expect_value('tests.text_of(''nope'', null)', null);
    -- A commit of another project, even a readable one
    perform tests.expect_error('select tests.list(''c3'')', 'PT404', 'commit not found');
    perform tests.expect_error('select tests.text_of(''a.txt'', ''c3'')', 'PT404', 'commit not found');
    perform tests.expect_rows('select content from public.blobs', 3);
  end loop;

  foreach who in array array['a5', 'a6', 'a7', 'anon'] loop
    if who = 'anon' then
      perform tests.login_anon();
    else
      perform tests.login_as(('00000000-0000-0000-0000-0000000000' || who)::uuid);
    end if;
    perform tests.expect_error('select tests.list(''c1'')', 'PT404', 'project not found');
    perform tests.expect_error('select tests.list(null)', 'PT404', 'project not found');
    perform tests.expect_error('select tests.text_of(''a.txt'', null)', 'PT404', 'project not found');
    perform tests.expect_value('select string_agg(content, '','') from public.blobs', 'public');
    perform tests.expect_rows('select * from public.files_at_commit(''00000000-0000-0000-0000-0000000000b2'')', 1);
    perform tests.expect_rows('select * from public.file_at_commit(''00000000-0000-0000-0000-0000000000b2'', ''a.txt'')', 1);
  end loop;
end
$$;

-- Nobody writes blobs directly.
select tests.login_as('00000000-0000-0000-0000-0000000000a1');
select tests.expect_error(q, '42501', 'permission denied for table blobs')
  from unnest(array['insert into public.blobs values (''00000000-0000-0000-0000-0000000000b1'', ''x'', 1, ''x'')',
                    'update public.blobs set content = ''forged''', 'delete from public.blobs', 'truncate public.blobs']) q;

-- No commits: an empty list, but asking for a commit is still an error.
select tests.logout();
update public.projects set head_commit_id = null where id = '00000000-0000-0000-0000-0000000000b2';
select tests.login_anon();
select tests.expect_rows('select * from public.files_at_commit(''00000000-0000-0000-0000-0000000000b2'')', 0);
select tests.expect_rows('select * from public.file_at_commit(''00000000-0000-0000-0000-0000000000b2'', ''a.txt'')', 0);
select tests.expect_error('select * from public.files_at_commit(''00000000-0000-0000-0000-0000000000b2'', gen_random_uuid())', 'PT404', 'commit not found');

-- Deleting a project deletes its blobs.
select tests.login_as('00000000-0000-0000-0000-0000000000a1');
select tests.expect_rows('delete from public.projects where id = ''00000000-0000-0000-0000-0000000000b1''', 1);
select tests.logout();
select tests.expect_rows('select 1 from public.blobs', 1);

-- An older database may have varchar columns. The functions promise text and used to fail then.
alter table public.file_tree alter column name type varchar(255), alter column type type varchar(10),
  alter column extension type varchar(50);
update public.projects set head_commit_id = '00000000-0000-0000-0000-0000000000c3' where id = '00000000-0000-0000-0000-0000000000b2';
select tests.login_as('00000000-0000-0000-0000-0000000000a1');
select tests.expect_rows($$ select f.* from public.files_at_commit('00000000-0000-0000-0000-0000000000b2') l,
  public.file_at_commit('00000000-0000-0000-0000-0000000000b2', l.path) f $$, 1);
select tests.logout();

rollback;
