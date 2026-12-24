-- Live drafts (the durable log behind collaborative editing), create_commit working together
-- with them, closed projects being read-only, and who may use which realtime channel.
-- Spec: "Live drafts" in docs/wave2-contract.md. Client: src/lib/collab/store.ts.
--
-- Safe to run on the existing database, and safe to run again. Run it in a single
-- transaction (the Supabase SQL editor and CLI, and scripts/db-test.sh, do this).
--
-- Afterwards turn off "Allow public access" in the dashboard's Realtime settings. Until then
-- anyone can still use public channels, which the policies below don't cover.
--
-- Lock order, to rule out deadlocks: project row, then draft rows by path. A push or compaction
-- locks only its own draft and must never lock the project, not even through a foreign key;
-- that is why collab_updates and collab_editors refer to collab_docs instead.

-- 1. Tables -------------------------------------------------------------------
-- Only the functions below touch them.

-- One row per file that was ever edited live. The row stays when the draft ends, so that
-- a generation number is never used twice for a path.
create table if not exists public.collab_docs (
  project_id    uuid    not null references public.projects (id) on delete cascade,
  path          text    not null,
  generation    integer not null default 1, -- of the current draft, or of the next one if there is none
  snapshot      bytea,                      -- start of the log; null: there is no draft
  snapshot_seq  bigint  not null default 0, -- the snapshot contains all entries up to here
  seq           bigint  not null default 0, -- newest entry
  saved_seq     bigint  not null default 0, -- entries up to here are committed; the draft is dirty if seq is higher
  log_size      integer not null default 0, -- see collab_push
  base_blob_sha text,                       -- the file at the head commit
  edited_at     timestamptz,
  primary key (project_id, path)
);

-- Yjs updates after the snapshot
create table if not exists public.collab_updates (
  project_id uuid   not null,
  path       text   not null,
  seq        bigint not null,
  data       bytea  not null,
  primary key (project_id, path, seq),
  foreign key (project_id, path) references public.collab_docs (project_id, path) on delete cascade
);

-- Who pushed to the current draft. Separate from the log, because compaction removes entries.
create table if not exists public.collab_editors (
  project_id uuid   not null,
  path       text   not null,
  user_id    uuid   not null,
  last_seq   bigint not null, -- their newest entry
  primary key (project_id, path, user_id),
  foreign key (project_id, path) references public.collab_docs (project_id, path) on delete cascade
);

alter table public.collab_docs    enable row level security;
alter table public.collab_updates enable row level security;
alter table public.collab_editors enable row level security;
revoke all on public.collab_docs, public.collab_updates, public.collab_editors from public, anon, authenticated;

-- 2. Internal helpers, not callable through the API ----------------------------

-- Raises unless the caller may edit the project now.
create or replace function public.collab_check_write(p_project_id uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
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
  if (select p.closed from public.projects p where p.id = p_project_id) then
    raise exception 'project is closed' using errcode = 'PT403';
  end if;
end
$$;

create or replace function public.collab_decode(p_data text, p_max_bytes integer) returns bytea
language plpgsql immutable security definer set search_path = '' as $$
declare
  v_data bytea;
begin
  begin
    v_data := decode(p_data, 'base64');
  exception when invalid_parameter_value then
    v_data := null;
  end;
  if v_data is null or v_data = '' then
    raise exception 'expected base64 data' using errcode = 'PT400';
  end if;
  if octet_length(v_data) > p_max_bytes then
    raise exception 'live edit is too large' using errcode = 'PT413';
  end if;
  return v_data;
end
$$;

-- The draft as collab_open returns it, or null. A single query, so it sees one moment in time
-- without having to lock anything.
create or replace function public.collab_state(
  p_project_id uuid, p_path text, p_since_generation integer, p_since_seq bigint
) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
           'generation', d.generation,
           -- encode() breaks lines
           'snapshot', case when not i.incremental then translate(encode(d.snapshot, 'base64'), E'\n', '') end,
           'updates', (select coalesce(jsonb_agg(translate(encode(u.data, 'base64'), E'\n', '') order by u.seq), '[]')
                         from public.collab_updates u
                        where u.project_id = d.project_id and u.path = d.path
                          and u.seq > case when i.incremental then p_since_seq else 0 end),
           'seq', d.seq,
           'logLength', d.log_size,
           'baseBlobSha', d.base_blob_sha,
           'dirty', d.seq > d.saved_seq)
    from public.collab_docs d
   cross join lateral (select coalesce(p_since_generation = d.generation and p_since_seq >= d.snapshot_seq,
                                       false) as incremental) i
   where d.project_id = p_project_id and d.path = p_path and d.snapshot is not null
$$;

-- Locks the draft and returns it, after checking that the caller may change it.
create or replace function public.collab_lock(
  p_project_id uuid, p_path text, p_generation integer,
  out seq bigint, out snapshot_seq bigint, out log_size integer
)
language plpgsql security definer set search_path = '' as $$
declare
  v_generation integer;
  v_exists     boolean;
begin
  perform public.collab_check_write(p_project_id);
  select d.generation, d.snapshot is not null, d.seq, d.snapshot_seq, d.log_size
    into v_generation, v_exists, seq, snapshot_seq, log_size
    from public.collab_docs d
   where d.project_id = p_project_id and d.path = p_path
     for update;
  -- Again: access may have been taken away while we waited for the lock.
  perform public.collab_check_write(p_project_id);
  if not coalesce(v_exists and v_generation = p_generation, false) then
    raise exception 'stale generation' using errcode = 'PT409', detail = coalesce(v_generation::text, '');
  end if;
end
$$;

-- 3. The live draft -----------------------------------------------------------

create or replace function public.collab_open(
  p_project_id uuid, p_path text, p_seed text default null, p_seed_blob_sha text default null,
  p_since_generation integer default null, p_since_seq bigint default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_state jsonb;
  v_seed  bytea;
begin
  if not public.can_read_project(p_project_id) then
    raise exception 'project not found' using errcode = 'PT404';
  end if;
  v_state := public.collab_state(p_project_id, p_path, p_since_generation, p_since_seq);
  if v_state is not null or p_seed is null then
    return v_state;
  end if;

  perform public.collab_check_write(p_project_id);
  v_seed := public.collab_decode(p_seed, 8388608);

  -- Keeps commits out, so that the seed can't become outdated between the check and the insert,
  -- and keeps the project from being closed. Others may start drafts at the same time.
  perform 1 from public.projects p where p.id = p_project_id for share;
  perform public.collab_check_write(p_project_id);
  v_state := public.collab_state(p_project_id, p_path, p_since_generation, p_since_seq);
  if v_state is not null then
    return v_state;
  end if;

  if not exists (select 1
                   from (select f.type, f.is_deleted, f.blob_sha
                           from public.file_tree f
                           join public.projects p on p.id = f.project_id
                           join public.commits c on c.id = p.head_commit_id
                          where f.project_id = p_project_id and f.path = p_path and f.commit_seq <= c.seq
                          order by f.commit_seq desc
                          limit 1) t
                  where t.type = 'file' and not t.is_deleted
                    and t.blob_sha is not distinct from p_seed_blob_sha) then
    raise exception 'seed is out of date' using errcode = 'PT409';
  end if;

  -- The first one wins. A second one waits here for the first and then changes nothing.
  insert into public.collab_docs as d (project_id, path, snapshot, base_blob_sha)
  values (p_project_id, p_path, v_seed, p_seed_blob_sha)
  on conflict (project_id, path) do update
     set snapshot = excluded.snapshot, base_blob_sha = excluded.base_blob_sha
   where d.snapshot is null;
  return public.collab_state(p_project_id, p_path, p_since_generation, p_since_seq);
end
$$;

-- logLength (log_size) is what makes clients compact, at more than 200. An entry counts once
-- per started 32 KB, so that a few huge ones trigger it as well.
--
-- Only clients can compact, since the database can't merge Yjs updates. Should they all fail
-- to, the log stops growing at 2000 (64 MB at most). The error is temporary: clients compact
-- when they next open the draft, and then the push goes through.
create or replace function public.collab_push(
  p_project_id uuid, p_path text, p_generation integer, p_update text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_doc  record;
  v_data bytea := public.collab_decode(p_update, 2097152);
  v_size integer := (octet_length(v_data) + 32767) / 32768;
begin
  v_doc := public.collab_lock(p_project_id, p_path, p_generation);
  if v_doc.log_size + v_size > 2000 then
    raise exception 'the live draft has to be compacted first' using errcode = 'PT429';
  end if;

  insert into public.collab_updates (project_id, path, seq, data)
  values (p_project_id, p_path, v_doc.seq + 1, v_data);
  insert into public.collab_editors as e (project_id, path, user_id, last_seq)
  values (p_project_id, p_path, auth.uid(), v_doc.seq + 1)
  on conflict (project_id, path, user_id) do update set last_seq = excluded.last_seq;
  update public.collab_docs d
     set seq = v_doc.seq + 1, log_size = v_doc.log_size + v_size, edited_at = now()
   where d.project_id = p_project_id and d.path = p_path;
  return jsonb_build_object('seq', v_doc.seq + 1, 'logLength', v_doc.log_size + v_size);
end
$$;

create or replace function public.collab_compact(
  p_project_id uuid, p_path text, p_generation integer, p_snapshot text, p_through_seq bigint
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_doc      record;
  v_snapshot bytea := public.collab_decode(p_snapshot, 8388608);
begin
  v_doc := public.collab_lock(p_project_id, p_path, p_generation);
  -- An older compaction that arrives late must not replace a newer snapshot.
  if p_through_seq is null or p_through_seq <= v_doc.snapshot_seq or p_through_seq > v_doc.seq then
    return;
  end if;

  delete from public.collab_updates u
   where u.project_id = p_project_id and u.path = p_path and u.seq <= p_through_seq;
  update public.collab_docs d
     set snapshot = v_snapshot, snapshot_seq = p_through_seq,
         log_size = (select coalesce(sum((octet_length(u.data) + 32767) / 32768), 0)
                       from public.collab_updates u
                      where u.project_id = p_project_id and u.path = p_path)
   where d.project_id = p_project_id and d.path = p_path;
end
$$;

-- Ends a draft without committing it, for one that no client can read any more: whoever may write
-- can store anything as a snapshot, and the database can't tell. The next one to open the file
-- starts a new draft from the latest commit.
create or replace function public.collab_reset(p_project_id uuid, p_path text, p_generation integer) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.collab_lock(p_project_id, p_path, p_generation);
  update public.collab_docs d
     set generation = d.generation + 1, snapshot = null, snapshot_seq = 0, seq = 0, saved_seq = 0,
         log_size = 0, base_blob_sha = null, edited_at = null
   where d.project_id = p_project_id and d.path = p_path;
  delete from public.collab_updates u where u.project_id = p_project_id and u.path = p_path;
  delete from public.collab_editors e where e.project_id = p_project_id and e.path = p_path;
end
$$;

-- Files with live edits that aren't committed, and who made them, latest first.
create or replace function public.collab_drafts(p_project_id uuid)
returns table (path text, updated_at timestamptz, editors jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.can_read_project(p_project_id) then
    raise exception 'project not found' using errcode = 'PT404';
  end if;
  return query
    select d.path, d.edited_at,
           (select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'name', u.name, 'avatar', u.avatar)
                                      order by e.last_seq desc), '[]')
              from public.collab_editors e
              join public.users u on u.id = e.user_id
             where e.project_id = d.project_id and e.path = d.path and e.last_seq > d.saved_seq)
      from public.collab_docs d
     where d.project_id = p_project_id and d.seq > d.saved_seq
     order by d.path;
end
$$;

-- 4. create_commit ------------------------------------------------------------
-- As in 0004, plus: refused in a closed project; settles the live drafts of the files it
-- changes; announces itself. The old version has to go, or calls would be ambiguous.
--
-- p_docs: [{path, generation, seq}], the drafts whose text up to seq is in this commit.
-- Entries for files that the commit doesn't change are ignored.
-- The errors 'stale generation' and 'file has unsaved live edits' have the paths in their
-- detail, as a JSON array.

drop function if exists public.create_commit(uuid, text, uuid, jsonb, jsonb);

create or replace function public.create_commit(
  p_project_id uuid, p_message text, p_parent_commit_id uuid, p_tree jsonb, p_changes jsonb,
  p_docs jsonb default null, p_force boolean default false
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
  v_closed  boolean;
  v_docs    jsonb := coalesce(p_docs, '[]');
  v_paths   jsonb;
  v_drafts  jsonb;
  v_message jsonb;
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
  select p.head_commit_id, p.closed into v_head, v_closed
    from public.projects p where p.id = p_project_id for update;
  if not found then
    raise exception 'project not found' using errcode = 'PT404';
  end if;
  -- Again: access may have been taken away while we waited for the lock.
  if not public.can_read_project(p_project_id) then
    raise exception 'project not found' using errcode = 'PT404';
  end if;
  if not public.can_write_project(p_project_id) then
    raise exception 'no write access to this project' using errcode = 'PT403';
  end if;
  if v_closed then
    raise exception 'project is closed' using errcode = 'PT403';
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
  if jsonb_typeof(v_docs) <> 'array' then
    raise exception 'p_docs must be an array' using errcode = 'PT400';
  end if;
  if jsonb_array_length(v_docs) > 500 then
    raise exception 'a commit can save at most 500 live drafts' using errcode = 'PT413';
  end if;
  if exists (select 1 from jsonb_to_recordset(v_docs) as l (path text, generation integer, seq bigint)
              where l.path is null or l.generation is null or l.seq is null or l.seq < 0)
     or (select count(*) <> count(distinct l.path) from jsonb_to_recordset(v_docs) as l (path text)) then
    raise exception 'p_docs needs a path, generation and seq for each draft, and each path once' using errcode = 'PT400';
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
    -- The checks for files inside files below look at every folder of a path.
    if cardinality(string_to_array(r.path, '/')) > 50 then
      raise exception 'path has more than 50 levels: "%"…', left(r.path, 100) using errcode = 'PT422';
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
       or r.change_type = 'renamed'
          and not exists (select 1 from public.file_tree f where f.path = r.old_path and f.commit_id = v_commit)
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

  -- And the other way round: the page of a commit shows only what is in file_changes, so nothing
  -- may change without being listed there. The old path of a renamed file is part of its rename.
  select n.path into v_path
    from public.file_tree n
    left join lateral (select f.type, f.is_deleted, f.blob_sha
                         from public.file_tree f
                        where f.project_id = p_project_id and f.path = n.path and f.commit_seq < v_seq
                        order by f.commit_seq desc
                        limit 1) o on true
   cross join lateral (select n.type = 'file' and not n.is_deleted as is_file,
                              coalesce(o.type = 'file' and not o.is_deleted, false) as was_file) k
   where n.commit_id = v_commit
     and (k.is_file <> k.was_file or k.is_file and n.blob_sha is distinct from o.blob_sha)
     and not exists (select 1 from public.file_changes ch where ch.commit_id = v_commit and ch.file_id = n.id)
     and (k.is_file or not exists (select 1 from public.file_changes ch
                                    where ch.commit_id = v_commit and ch.change_type = 'renamed' and ch.old_path = n.path))
   limit 1;
  if found then
    raise exception 'p_changes does not mention "%"', v_path using errcode = 'PT422';
  end if;

  -- Live drafts of the changed files. Nobody can start one meanwhile, because that needs the
  -- project row; and once these rows are locked, nobody can push to them either.
  perform 1
    from public.collab_docs d
   where d.project_id = p_project_id
     and d.path in (select f.path from public.file_tree f where f.commit_id = v_commit)
   order by d.path
     for update;

  select jsonb_agg(l.path order by l.path) into v_paths
    from jsonb_to_recordset(v_docs) as l (path text, generation integer, seq bigint)
    join public.file_tree f on f.commit_id = v_commit and f.path = l.path
   where not exists (select 1 from public.collab_docs d
                      where d.project_id = p_project_id and d.path = l.path
                        and d.snapshot is not null and d.generation = l.generation);
  if v_paths is not null then
    raise exception 'stale generation' using errcode = 'PT409', detail = v_paths::text;
  end if;
  if exists (select 1
               from jsonb_to_recordset(v_docs) as l (path text, generation integer, seq bigint)
               join public.file_tree f on f.commit_id = v_commit and f.path = l.path
               join public.collab_docs d on d.project_id = p_project_id and d.path = l.path
              where l.seq > d.seq) then
    raise exception 'p_docs has a seq that does not exist yet' using errcode = 'PT400';
  end if;

  -- A listed draft lives on if its file does. Any other draft ends here, which must not
  -- throw away edits that are neither committed nor listed.
  if not coalesce(p_force, false) then
    select jsonb_agg(d.path order by d.path) into v_paths
      from public.collab_docs d
      join public.file_tree f on f.commit_id = v_commit and f.path = d.path
      left join jsonb_to_recordset(v_docs) as l (path text, seq bigint) on l.path = d.path
     where d.project_id = p_project_id and d.snapshot is not null
       and (l.path is null or f.type <> 'file' or f.is_deleted)
       and d.seq > greatest(d.saved_seq, l.seq); -- greatest() skips nulls
    if v_paths is not null then
      raise exception 'file has unsaved live edits' using errcode = 'PT409', detail = v_paths::text;
    end if;
  end if;

  with draft as (
    select d.path, f.blob_sha, l.seq, l.path is not null and f.type = 'file' and not f.is_deleted as is_kept
      from public.collab_docs d
      join public.file_tree f on f.commit_id = v_commit and f.path = d.path
      left join jsonb_to_recordset(v_docs) as l (path text, seq bigint) on l.path = d.path
     where d.project_id = p_project_id and d.snapshot is not null
  ), kept as (
    update public.collab_docs d
       set base_blob_sha = draft.blob_sha, saved_seq = draft.seq
      from draft
     where d.project_id = p_project_id and d.path = draft.path and draft.is_kept
    returning d.path, d.generation, d.base_blob_sha
  ), ended as (
    update public.collab_docs d
       set generation = d.generation + 1, snapshot = null, snapshot_seq = 0, seq = 0, saved_seq = 0,
           log_size = 0, base_blob_sha = null, edited_at = null
      from draft
     where d.project_id = p_project_id and d.path = draft.path and not draft.is_kept
    returning d.path, d.generation, draft.blob_sha
  ), no_log as (
    delete from public.collab_updates u using ended where u.project_id = p_project_id and u.path = ended.path
  ), no_editors as (
    delete from public.collab_editors e using ended where e.project_id = p_project_id and e.path = ended.path
  )
  select coalesce(jsonb_agg(jsonb_build_object('path', x.path, 'generation', x.generation, 'baseBlobSha', x.base_blob_sha)
                            order by x.path), '[]')
    into v_drafts
    from (select * from kept union all select * from ended) x;

  update public.projects set head_commit_id = v_commit where id = p_project_id;

  -- Tell everyone who has the repository open. It goes out when this transaction commits.
  -- Only a convenience: whatever goes wrong here must not undo the commit.
  begin
    select jsonb_build_object(
             'commitId', v_commit, 'seq', v_seq,
             'committer', jsonb_build_object('id', auth.uid(),
                                             'name', (select u.name from public.users u where u.id = auth.uid())),
             'paths', (select jsonb_agg(f.path order by f.path) from public.file_tree f where f.commit_id = v_commit),
             'drafts', v_drafts)
      into v_message;
    -- Realtime drops messages that are too large (256 KB on the smallest plan).
    if octet_length(v_message::text) > 200000 then
      v_message := v_message || '{"paths": [], "drafts": [], "truncated": true}';
    end if;
    perform realtime.send(v_message, 'commit-created', 'repo:' || p_project_id, true);
  exception when others then
    raise warning 'commit % was not announced: % (%)', v_commit, sqlerrm, sqlstate;
  end;

  return v_commit;
end
$$;

-- 5. Realtime channels --------------------------------------------------------
--   doc:<project id>:<sha256 of the path>   live edits of one file
--   repo:<project id>                       announcements by create_commit

-- The project a channel belongs to, or null for any other name. Only lowercase, so that a
-- file has a single channel.
create or replace function public.channel_project(p_topic text) returns uuid
language sql immutable security definer set search_path = '' as $$
  select case when p_topic ~ '^(repo:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|doc:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}:[0-9a-f]{64})$'
              then split_part(p_topic, ':', 2)::uuid end
$$;

create or replace function public.can_read_channel(p_topic text) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.can_read_project(public.channel_project(p_topic))
$$;

create or replace function public.can_send_to_channel(p_topic text, p_extension text) returns boolean
language sql stable security definer set search_path = '' as $$
  select case p_extension
           when 'presence' then auth.uid() is not null and public.can_read_channel(p_topic)
           when 'broadcast' then p_topic like 'doc:%'
             and public.can_write_project(public.channel_project(p_topic))
             and exists (select 1 from public.projects p
                          where p.id = public.channel_project(p_topic) and p.closed is not true)
           else false
         end
$$;

-- Supabase owns this table and has already enabled RLS on it. Realtime tests access with
-- made-up rows after setting realtime.topic(), so only that and "extension" can be relied on.
-- The subselects make Postgres call the functions once per statement instead of per row.
drop policy if exists colab_editor_receive on realtime.messages;
create policy colab_editor_receive on realtime.messages
  for select to anon, authenticated
  using (extension in ('broadcast', 'presence') and (select public.can_read_channel(realtime.topic())));

drop policy if exists colab_editor_send on realtime.messages;
create policy colab_editor_send on realtime.messages
  for insert to authenticated
  with check (case extension
                when 'broadcast' then (select public.can_send_to_channel(realtime.topic(), 'broadcast'))
                when 'presence' then (select public.can_send_to_channel(realtime.topic(), 'presence'))
                else false
              end);

do $$
declare
  v_others text;
begin
  select string_agg(p.policyname, ', ') into v_others
    from pg_catalog.pg_policies p
   where p.schemaname = 'realtime' and p.tablename = 'messages'
     and p.policyname not in ('colab_editor_receive', 'colab_editor_send');
  if v_others is not null then
    raise warning 'realtime.messages has other policies: %. Policies add up, so check that they don''t open the doc: and repo: channels.', v_others;
  end if;
end
$$;

-- 6. Who may call them --------------------------------------------------------

revoke all on function
  public.collab_check_write(uuid),
  public.collab_decode(text, integer),
  public.collab_state(uuid, text, integer, bigint),
  public.collab_lock(uuid, text, integer),
  public.collab_open(uuid, text, text, text, integer, bigint),
  public.collab_push(uuid, text, integer, text),
  public.collab_compact(uuid, text, integer, text, bigint),
  public.collab_reset(uuid, text, integer),
  public.collab_drafts(uuid),
  public.create_commit(uuid, text, uuid, jsonb, jsonb, jsonb, boolean),
  public.channel_project(text),
  public.can_read_channel(text),
  public.can_send_to_channel(text, text)
from public, anon, authenticated;
grant execute on function
  public.collab_open(uuid, text, text, text, integer, bigint),
  public.collab_drafts(uuid),
  public.can_read_channel(text)
to anon, authenticated;
grant execute on function
  public.collab_push(uuid, text, integer, text),
  public.collab_compact(uuid, text, integer, text, bigint),
  public.collab_reset(uuid, text, integer),
  public.create_commit(uuid, text, uuid, jsonb, jsonb, jsonb, boolean),
  public.can_send_to_channel(text, text)
to authenticated;
