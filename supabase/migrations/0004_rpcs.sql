-- File contents stored once per project (blobs), and the functions that create projects
-- and commits and read files at a commit. Spec: docs/wave1-contract.md.
--
-- Safe to run on the existing database, and safe to run again. Run it in a single
-- transaction (the Supabase SQL editor and CLI, and scripts/db-test.sh, do this).
--
-- file_tree.content and file_changes.old_content/new_content are copied into blobs and
-- then no longer read or written. A later migration drops them.

-- 1. Blobs --------------------------------------------------------------------

create table if not exists public.blobs (
  project_id uuid    not null references public.projects (id) on delete cascade,
  sha256     text    not null, -- encode(sha256(convert_to(content, 'UTF8')), 'hex')
  size       integer not null, -- in bytes
  content    text    not null,
  primary key (project_id, sha256)
);

alter table public.blobs enable row level security;
revoke all on public.blobs from public, anon, authenticated;
grant select on public.blobs to anon, authenticated;
drop policy if exists blobs_select on public.blobs;
create policy blobs_select on public.blobs
  for select to anon, authenticated using (public.can_read_project(project_id));

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if has_table_privilege(r, 'public.blobs', 'delete, truncate')
       or has_any_column_privilege(r, 'public.blobs', 'insert, update') then
      raise exception 'role % can still write public.blobs; look for a grant made by another role', r;
    end if;
  end loop;
end
$$;

alter table public.file_tree    add column if not exists blob_sha text;
alter table public.file_changes add column if not exists old_blob_sha text;
alter table public.file_changes add column if not exists new_blob_sha text;

-- For the checks in create_commit, and for deleting commits along with their project.
create index if not exists file_tree_commit_id_idx on public.file_tree (commit_id);

-- 2. Backfill -----------------------------------------------------------------
-- Rows whose content is null keep a null hash: the content is unknown, not empty.

insert into public.blobs (project_id, sha256, size, content)
select t.project_id, encode(sha256(convert_to(t.content, 'UTF8')), 'hex'), octet_length(t.content), t.content
  from (select f.project_id, f.content
          from public.file_tree f
         where f.type = 'file' and f.blob_sha is null
        union all
        select c.project_id, x.content
          from public.file_changes ch
          join public.commits c on c.id = ch.commit_id
         cross join lateral (values (ch.old_content, ch.old_blob_sha),
                                    (ch.new_content, ch.new_blob_sha)) x (content, sha)
         where x.sha is null) t
 where t.content is not null
on conflict do nothing;

-- The old app counted characters, not bytes, so the size is corrected too.
update public.file_tree
   set blob_sha = encode(sha256(convert_to(content, 'UTF8')), 'hex'),
       size = octet_length(content)
 where type = 'file' and content is not null and blob_sha is null;

update public.file_changes
   set old_blob_sha = coalesce(old_blob_sha, encode(sha256(convert_to(old_content, 'UTF8')), 'hex')),
       new_blob_sha = coalesce(new_blob_sha, encode(sha256(convert_to(new_content, 'UTF8')), 'hex'))
 where (old_content is not null and old_blob_sha is null)
    or (new_content is not null and new_blob_sha is null);

-- 3. create_project -----------------------------------------------------------

create or replace function public.create_project(
  p_name text, p_description text, p_is_public boolean, p_readme text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_project uuid;
  v_commit  uuid;
  v_file    uuid;
  v_sha     text;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = 'PT401';
  end if;
  if octet_length(p_readme) > 1048576 then
    raise exception 'README.md is larger than 1 MB' using errcode = 'PT413';
  end if;

  -- The trigger check_project_name rejects bad names with PT400.
  begin
    insert into public.projects (name, description, created_by, is_public, closed, updated_at)
    values (p_name, p_description, auth.uid(), coalesce(p_is_public, false), false, now())
    returning id into v_project;
  exception when unique_violation then
    raise exception 'project already exists' using errcode = 'PT409';
  end;

  insert into public.project_members (project_id, user_id, role, "invitationStatus", joined_at)
  values (v_project, auth.uid(), 'admin', 'accepted', now());

  insert into public.commits (project_id, message, committer_id, seq, committed_at)
  values (v_project, 'Initial commit', auth.uid(), 1, now())
  returning id into v_commit;

  if p_readme <> '' then
    v_sha := encode(sha256(convert_to(p_readme, 'UTF8')), 'hex');
    insert into public.blobs (project_id, sha256, size, content)
    values (v_project, v_sha, octet_length(p_readme), p_readme);
    insert into public.file_tree
      (project_id, commit_id, commit_seq, path, name, type, size, extension, mime_type, blob_sha)
    values
      (v_project, v_commit, 1, 'README.md', 'README.md', 'file', octet_length(p_readme), 'md', 'text/plain', v_sha)
    returning id into v_file;
    insert into public.file_changes (commit_id, file_id, change_type, new_path, new_blob_sha, additions, deletions)
    values (v_commit, v_file, 'added', 'README.md', v_sha, cardinality(string_to_array(p_readme, E'\n')), 0);
  end if;

  update public.projects set head_commit_id = v_commit where id = v_project;
  return v_project;
end
$$;

-- 4. create_commit ------------------------------------------------------------
-- The limits and path rules are mirrored in src/utils/supabase/repo-files.ts.

create or replace function public.create_commit(
  p_project_id uuid, p_message text, p_parent_commit_id uuid, p_tree jsonb, p_changes jsonb
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_head    uuid;
  v_seq     bigint;
  v_commit  uuid;
  v_changes jsonb := coalesce(p_changes, '[]');
  v_total   bigint := 0;
  v_name    text;
  v_size    integer;
  v_sha     text;
  v_path    text;
  v_parent  text;
  v_files   text[];
  r         record;
  v_new     public.file_tree;
  v_old     public.file_tree;
  v_is_file  boolean;
  v_was_file boolean;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = 'PT401';
  end if;
  if not public.can_read_project(p_project_id) then
    raise exception 'project not found' using errcode = 'PT404';
  end if;
  if not public.can_write_project(p_project_id) then
    raise exception 'no write access to this project' using errcode = 'PT403';
  end if;

  -- Commits to one project queue up here, so the head can't move until we are done.
  select p.head_commit_id into v_head from public.projects p where p.id = p_project_id for update;
  if not found then
    raise exception 'project not found' using errcode = 'PT404';
  end if;
  if p_parent_commit_id is distinct from v_head then
    raise exception 'stale parent commit' using errcode = 'PT409';
  end if;

  if jsonb_typeof(p_tree) is distinct from 'array' or jsonb_typeof(v_changes) <> 'array' then
    raise exception 'p_tree and p_changes must be arrays' using errcode = 'PT400';
  end if;
  if jsonb_array_length(p_tree) = 0 then
    raise exception 'no changes to commit' using errcode = 'PT400';
  end if;
  if jsonb_array_length(p_tree) > 500 or jsonb_array_length(v_changes) > 500 then
    raise exception 'a commit can change at most 500 files and folders' using errcode = 'PT413';
  end if;
  if octet_length(p_message) > 65536 then
    raise exception 'commit message is larger than 64 KB' using errcode = 'PT413';
  end if;

  select coalesce(max(c.seq), 0) + 1 into v_seq from public.commits c where c.project_id = p_project_id;
  insert into public.commits (project_id, message, committer_id, parent_commit_id, seq, committed_at)
  values (p_project_id, coalesce(nullif(btrim(p_message), ''), 'Update files'), auth.uid(), v_head, v_seq, now())
  returning id into v_commit;

  -- Files and folders
  for r in
    select * from jsonb_to_recordset(p_tree)
      as t (path text, name text, type text, content text, blob_sha text, mime_type text, is_deleted boolean)
  loop
    if octet_length(r.path) > 1024 then
      raise exception 'path is longer than 1024 bytes: "%"…', left(r.path, 100) using errcode = 'PT422';
    end if;
    -- An empty segment also covers an empty path, a leading or trailing "/" and "//".
    if r.path is null
       or r.path ~ '[\u0001-\u001f\u007f-\u009f\\]'
       or exists (select 1 from unnest(coalesce(nullif(string_to_array(r.path, '/'), '{}'), array[''])) s
                   where s in ('', '.', '..') or octet_length(s) > 255) then
      raise exception 'invalid path "%"', r.path using errcode = 'PT422';
    end if;

    v_name := substring(r.path from '[^/]+$');
    if r.name is distinct from v_name then
      raise exception 'name does not match path "%"', r.path using errcode = 'PT422';
    end if;
    if r.type is null or r.type not in ('file', 'dir') then
      raise exception 'invalid type for "%"', r.path using errcode = 'PT422';
    end if;
    if octet_length(r.mime_type) > 255 then
      raise exception 'invalid mime type for "%"', r.path using errcode = 'PT422';
    end if;
    if exists (select 1 from public.file_tree f where f.path = r.path and f.commit_id = v_commit) then
      raise exception 'path "%" appears twice', r.path using errcode = 'PT422';
    end if;

    r.is_deleted := coalesce(r.is_deleted, false);
    v_size := 0;
    v_sha := null;
    if r.is_deleted or r.type = 'dir' then
      if r.content is not null or r.blob_sha is not null then
        raise exception 'only a live file can have content: "%"', r.path using errcode = 'PT422';
      end if;
    elsif (r.content is null) = (r.blob_sha is null) then
      raise exception 'file "%" needs either content or blob_sha', r.path using errcode = 'PT422';
    elsif r.content is not null then
      v_size := octet_length(r.content);
      v_total := v_total + v_size;
      if v_size > 1048576 then
        raise exception 'file "%" is larger than 1 MB', r.path using errcode = 'PT413';
      end if;
      if v_total > 4194304 then
        raise exception 'a commit can contain at most 4 MB of new content' using errcode = 'PT413';
      end if;
      v_sha := encode(sha256(convert_to(r.content, 'UTF8')), 'hex');
      insert into public.blobs (project_id, sha256, size, content)
      values (p_project_id, v_sha, v_size, r.content)
      on conflict do nothing;
    else
      -- Same message whether or not another project has it.
      select b.sha256, b.size into v_sha, v_size
        from public.blobs b where b.project_id = p_project_id and b.sha256 = r.blob_sha;
      if not found then
        raise exception 'unknown blob_sha for "%"', r.path using errcode = 'PT422';
      end if;
    end if;

    insert into public.file_tree
      (project_id, commit_id, commit_seq, path, name, type, size, extension, mime_type, is_deleted, blob_sha)
    values
      (p_project_id, v_commit, v_seq, r.path, v_name, r.type, v_size,
       case when v_sha is not null then nullif(substring(v_name from '\.([^.]*)$'), '') end,
       case when v_sha is not null then coalesce(r.mime_type, 'text/plain') end,
       r.is_deleted, v_sha);
  end loop;

  -- Nothing may end up inside a file. Only paths of this commit are checked, so an old
  -- inconsistency elsewhere doesn't block unrelated commits.
  -- First: is a new or kept entry of this commit inside a file?
  select a.path, a.parent into v_path, v_parent
    from (select f.path, array_to_string((string_to_array(f.path, '/'))[1:i], '/') as parent
            from public.file_tree f
           cross join lateral generate_series(1, cardinality(string_to_array(f.path, '/')) - 1) i
           where f.commit_id = v_commit and f.project_id = p_project_id and not f.is_deleted) a
   cross join lateral (select f.type, f.is_deleted
                         from public.file_tree f
                        where f.project_id = p_project_id and f.path = a.parent
                        order by f.commit_seq desc
                        limit 1) p
   where p.type = 'file' and not p.is_deleted
   limit 1;
  -- Second: is something older inside a path that has only now become a file?
  if not found then
    select array_agg(f.path) into v_files
      from public.file_tree f
     where f.commit_id = v_commit and f.project_id = p_project_id and f.type = 'file' and not f.is_deleted
       and not coalesce((select o.type = 'file' and not o.is_deleted
                           from public.file_tree o
                          where o.project_id = p_project_id and o.path = f.path and o.commit_seq < v_seq
                          order by o.commit_seq desc
                          limit 1), false);
    select l.path, a.parent into v_path, v_parent
      from public.files_at_commit(p_project_id, v_commit) l
     cross join lateral (select array_to_string((string_to_array(l.path, '/'))[1:i], '/') as parent
                           from generate_series(1, cardinality(string_to_array(l.path, '/')) - 1) i) a
     where v_files is not null and a.parent = any (v_files)
     limit 1;
  end if;
  if found then
    raise exception '"%" can''t be inside "%", which is a file', v_path, v_parent using errcode = 'PT422';
  end if;

  -- History. A change has to agree with the rows written above and with the parent commit.
  for r in
    select * from jsonb_to_recordset(v_changes)
      as t (path text, change_type text, old_path text, new_path text, additions integer, deletions integer)
  loop
    select * into v_new from public.file_tree f where f.path = r.path and f.commit_id = v_commit;
    v_is_file := found and v_new.type = 'file' and not v_new.is_deleted;
    select * into v_old
      from public.file_tree f
     where f.project_id = p_project_id and f.path = coalesce(r.old_path, r.path) and f.commit_seq < v_seq
     order by f.commit_seq desc
     limit 1;
    v_was_file := found and v_old.type = 'file' and not v_old.is_deleted;

    if v_new.id is null
       or exists (select 1 from public.file_changes ch where ch.commit_id = v_commit and ch.file_id = v_new.id)
       or not coalesce(case r.change_type
            when 'added'    then v_is_file and not v_was_file and r.old_path is null and r.new_path = r.path
            when 'modified' then v_is_file and v_was_file and r.old_path = r.path and r.new_path = r.path
            when 'renamed'  then v_is_file and v_was_file and r.old_path <> r.path and r.new_path = r.path
            when 'deleted'  then not v_is_file and v_was_file and r.old_path = r.path and r.new_path is null
          end, false) then
      raise exception 'inconsistent change for "%"', left(r.path, 1024) using errcode = 'PT422';
    end if;

    insert into public.file_changes
      (commit_id, file_id, change_type, old_path, new_path, old_blob_sha, new_blob_sha, additions, deletions)
    values
      (v_commit, v_new.id, r.change_type, r.old_path, r.new_path,
       case when r.old_path is not null then v_old.blob_sha end, v_new.blob_sha,
       greatest(coalesce(r.additions, 0), 0), greatest(coalesce(r.deletions, 0), 0));
  end loop;

  update public.projects set head_commit_id = v_commit where id = p_project_id;
  return v_commit;
end
$$;

-- 5. Reading ------------------------------------------------------------------

create or replace function public.files_at_commit(p_project_id uuid, p_commit_id uuid default null)
returns table (id uuid, path text, name text, type text, size integer, extension text, blob_sha text)
language plpgsql stable security definer set search_path = ''
-- The storage is SSD. With the default of 4 the planner sorts the whole history on disk
-- instead of reading file_tree_project_path_seq_idx in order, which is about 3x slower.
set random_page_cost = 1.1
as $$
declare
  v_seq bigint;
begin
  if not public.can_read_project(p_project_id) then
    raise exception 'project not found' using errcode = 'PT404';
  end if;
  select c.seq into v_seq
    from public.projects p
    join public.commits c on c.id = coalesce(p_commit_id, p.head_commit_id) and c.project_id = p.id
   where p.id = p_project_id;
  if not found and p_commit_id is not null then
    raise exception 'commit not found' using errcode = 'PT404';
  end if;

  -- Without any commit v_seq is null and the result is empty.
  return query
    -- Older databases may have varchar here, which a function returning text refuses.
    select t.id, t.path::text, t.name::text, t.type::text, t.size, t.extension::text, t.blob_sha
      from (select distinct on (f.path)
                   f.id, f.path, f.name, f.type, f.size, f.extension, f.blob_sha, f.is_deleted
              from public.file_tree f
             where f.project_id = p_project_id and f.commit_seq <= v_seq
             order by f.path, f.commit_seq desc) t
     where not t.is_deleted
     order by t.path;
end
$$;

-- commit_id is the commit that was read (the head when p_commit_id is null), so that an
-- editor can pass it back as the parent of its next commit.
create or replace function public.file_at_commit(p_project_id uuid, p_path text, p_commit_id uuid default null)
returns table (id uuid, path text, name text, type text, size integer, extension text,
               blob_sha text, content text, commit_id uuid)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_commit uuid;
  v_seq    bigint;
begin
  if not public.can_read_project(p_project_id) then
    raise exception 'project not found' using errcode = 'PT404';
  end if;
  select c.id, c.seq into v_commit, v_seq
    from public.projects p
    join public.commits c on c.id = coalesce(p_commit_id, p.head_commit_id) and c.project_id = p.id
   where p.id = p_project_id;
  if not found and p_commit_id is not null then
    raise exception 'commit not found' using errcode = 'PT404';
  end if;

  return query
    select t.id, t.path::text, t.name::text, t.type::text, t.size, t.extension::text, t.blob_sha, b.content, v_commit
      from (select f.*
              from public.file_tree f
             where f.project_id = p_project_id and f.path = p_path and f.commit_seq <= v_seq
             order by f.commit_seq desc
             limit 1) t
      left join public.blobs b on b.project_id = p_project_id and b.sha256 = t.blob_sha
     where not t.is_deleted;
end
$$;

-- 6. Who may call them --------------------------------------------------------

revoke all on function
  public.create_project(text, text, boolean, text),
  public.create_commit(uuid, text, uuid, jsonb, jsonb),
  public.files_at_commit(uuid, uuid),
  public.file_at_commit(uuid, text, uuid)
from public, anon, authenticated;
grant execute on function
  public.create_project(text, text, boolean, text),
  public.create_commit(uuid, text, uuid, jsonb, jsonb),
  public.files_at_commit(uuid, uuid),
  public.file_at_commit(uuid, text, uuid)
to authenticated;
grant execute on function
  public.files_at_commit(uuid, uuid),
  public.file_at_commit(uuid, text, uuid)
to anon;
