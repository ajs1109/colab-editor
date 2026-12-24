-- create_project
begin;
\ir 10_fixtures.sql

select tests.login_as('00000000-0000-0000-0000-0000000000a7');
select public.create_project('Demo', 'A demo', true, E'# Héllo\nx\n') as id \gset
select tests.logout();
select set_config('t.demo', :'id', true);

do $$
declare
  p  public.projects;
  c  public.commits;
  f  public.file_tree;
  ch public.file_changes;
  sha text := encode(sha256(convert_to(E'# Héllo\nx\n', 'UTF8')), 'hex');
begin
  select * into strict p from public.projects where id = current_setting('t.demo')::uuid;
  if (p.name, p.description, p.is_public, p.closed, p.created_by)
     is distinct from ('Demo', 'A demo', true, false, '00000000-0000-0000-0000-0000000000a7'::uuid) then
    raise exception 'unexpected project %', p;
  end if;
  perform 1 from public.project_members
   where project_id = p.id and user_id = p.created_by and role = 'admin' and "invitationStatus" = 'accepted';
  if not found then raise exception 'no owner membership'; end if;

  select * into strict c from public.commits where project_id = p.id;
  if (c.id, c.message, c.seq, c.committer_id, c.parent_commit_id)
     is distinct from (p.head_commit_id, 'Initial commit', 1::bigint, p.created_by, null::uuid) then
    raise exception 'unexpected commit %', c;
  end if;

  select * into strict f from public.file_tree where project_id = p.id;
  if (f.commit_id, f.commit_seq, f.path, f.name, f.type, f.size, f.extension, f.blob_sha, f.content, f.is_deleted)
     is distinct from (c.id, 1::bigint, 'README.md', 'README.md', 'file', 11, 'md', sha, null::text, false) then
    raise exception 'unexpected file %', f;
  end if;
  select * into strict ch from public.file_changes where commit_id = c.id;
  if (ch.file_id, ch.change_type, ch.old_path, ch.new_path, ch.old_blob_sha, ch.new_blob_sha, ch.additions, ch.deletions)
     is distinct from (f.id, 'added', null::text, 'README.md', null::text, sha, 3, 0) then
    raise exception 'unexpected change %', ch;
  end if;
end
$$;

select tests.login_as('00000000-0000-0000-0000-0000000000a7');
select tests.expect_value(
  'select content from public.file_at_commit(current_setting(''t.demo'')::uuid, ''README.md'')', E'# Héllo\nx\n');

-- Names: unique per owner whatever the case; other owners may use the same one.
select tests.expect_error('select public.create_project(''dEMO'', '''', true, '''')', 'PT409', 'project already exists');
select tests.expect_rows('select public.create_project(''secret'', null, null, null)', 1);
select tests.expect_error(format('select public.create_project(%L, '''', true, '''')', n), 'PT400', 'project name must be')
  from unnest(array['', 'a b', '.x', 'x.git', repeat('x', 101), null]) n;

-- Without a README there is a commit but no file. Visibility defaults to private.
select tests.expect_value('select is_public from public.projects where name = ''secret''', 'false');
select tests.expect_rows('select public.create_project(''empty'', '''', false, '''')', 1);
select tests.expect_rows(
  'select 1 from public.projects p join public.commits c on c.id = p.head_commit_id
    where p.name in (''empty'', ''secret'') and c.seq = 1', 2);
select tests.expect_rows(
  'select f.* from public.projects p, public.files_at_commit(p.id) f where p.name in (''empty'', ''secret'')', 0);

-- README limit in bytes
select tests.expect_rows('select public.create_project(''big'', '''', false, repeat(''é'', 524288))', 1);
select tests.expect_error('select public.create_project(''big2'', '''', false, repeat(''é'', 524288) || ''x'')', 'PT413', '1 MB');
select tests.expect_rows('select 1 from public.projects where name = ''big2''', 0);

-- Signed out: a visitor may not call it, and a session without a user gets 401.
select tests.login_anon();
select tests.expect_error('select public.create_project(''x'', '''', true, '''')', '42501', 'permission denied for function');
select tests.logout();
select tests.expect_error('select public.create_project(''x'', '''', true, '''')', 'PT401', 'not signed in');

rollback;
