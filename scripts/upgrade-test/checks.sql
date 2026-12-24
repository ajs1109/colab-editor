-- The upgraded old database (old-schema.sql, old-data.sql, fixes.sql) has kept its data and
-- works with the functions the new app calls. Runs in a transaction that is rolled back.
-- Used by scripts/upgrade-test/run.mjs.

create function pg_temp.act_as(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true),
         set_config('request.jwt.claim.sub', p_user::text, true);
$$;

do $$
declare
  ada     constant uuid := '00000000-0000-4000-8000-000000000001';
  john    constant uuid := '00000000-0000-4000-8000-000000000003';
  site    constant uuid := '00000000-0000-4000-8000-0000000000a1';
  v_head  uuid;
  v_new   uuid;
  v_text  text;
begin
  -- Old rows
  assert (select array_agg(seq order by seq) from public.commits where project_id = site) = array[1, 2, 3]::bigint[], 'commit numbers';
  assert (select head_commit_id is not null from public.projects where id = '00000000-0000-4000-8000-0000000000a3'), 'head of a commit without a time';
  assert (select role from public.project_members where id = '00000000-0000-4000-8000-0000000000b1') = 'admin', 'the owner is an admin';
  assert (select count(*) from public.users) = 6, 'every account has a profile';
  assert not exists (select 1 from public.users where name <> lower(name)), 'usernames are lowercase';
  assert (select content from public.file_tree where id = '00000000-0000-4000-8000-0000000000d4') = 'é😀', 'old contents are still there';

  assert not exists (select 1 from pg_stats where schemaname = 'public'
                      and (tablename, attname) in (('file_tree', 'path'), ('commits', 'message'), ('projects', 'name'))),
         'no statistics on private texts';

  -- The owner reads, commits, and creates a project
  perform pg_temp.act_as(ada);
  set local role authenticated;
  assert (select array_agg(path) from public.files_at_commit(site)) = array['b.txt', 'gone.txt', 'src', 'src/a.ts'], 'file list';
  select content, commit_id into v_text, v_head from public.file_at_commit(site, 'b.txt');
  assert v_text = 'é😀', 'old file can be read';
  v_new := public.create_commit(site, 'After the upgrade', v_head,
    '[{"path": "b.txt", "name": "b.txt", "type": "file", "content": "new"}]',
    '[{"path": "b.txt", "change_type": "modified", "old_path": "b.txt", "new_path": "b.txt", "additions": 1, "deletions": 1}]');
  assert (select seq from public.commits where id = v_new) = 4, 'the next commit';
  perform public.create_project('fresh', 'd', false, '# Hi');
  perform public.collab_open(site, 'b.txt', 'AQID', (select blob_sha from public.file_at_commit(site, 'b.txt')));

  -- A stranger to john's private project
  assert not exists (select 1 from public.projects where id = '00000000-0000-4000-8000-0000000000a3'), 'private stays private';
  begin
    perform email from public.users limit 1;
    raise exception 'email addresses can be read';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.commits (project_id, message, seq) values (site, 'forged', 99);
    raise exception 'history can be forged';
  exception when insufficient_privilege then null;
  end;

  -- A member from before the upgrade still has access
  perform pg_temp.act_as(john);
  assert public.project_role(site) = 'write', 'old membership';
  reset role;

  -- Deleting an account keeps its commits in projects of others
  delete from auth.users where id = john;
  assert (select count(*) from public.commits where project_id = site) = 4, 'commits outlive their author';
  perform pg_temp.act_as(ada);
  set local role authenticated;
  delete from public.projects where id = site;
  assert not exists (select 1 from public.projects where id = site), 'the owner can delete a project';
  reset role;

  -- Sign-up, with the kind of metadata that Google and GitHub send
  insert into auth.users (id, email, raw_user_meta_data, raw_app_meta_data)
  values ('00000000-0000-4000-8000-0000000000ff', 'new@example.test', '{"full_name": "New Person"}', '{"provider": "google"}');
  assert (select name is null from public.users where id = '00000000-0000-4000-8000-0000000000ff'), 'sign-up creates a profile without a name';
end
$$;
