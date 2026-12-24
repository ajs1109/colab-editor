-- Limits against abuse: how fast things can be created, and how much can be stored.
--
-- Safe to run on the existing database, and safe to run again. Run it in a single
-- transaction (the Supabase SQL editor and CLI, and scripts/db-test.sh, do this). It replaces
-- collab_push and collab_compact from 0007 and invite_member from 0008, so after re-running
-- one of those, run this again.
--
-- Errors: PT429 for doing something too often, PT413 for having too much. The messages are
-- meant for the user. Without a signed-in user (migrations, the dashboard, the service role)
-- nothing is limited, but storage is still counted.
--
-- Whoever is above a limit already keeps everything, and can read and delete.
--
-- Lock order, to rule out deadlocks: project row, rate_counters, draft rows by path, and last
-- the per-owner advisory locks, after which nothing waits for anything any more. Every function
-- takes its counters in the same order. The one exception is commit_files_day, which comes after
-- the drafts; whoever waits for it already waited for commits_hour of the same person.
-- A push takes its draft and, only when the draft has grown by another 64 KB, an advisory lock.

-- 1. The limits ---------------------------------------------------------------
-- All of them are here. To change one, update its row: it applies at once, and running this
-- migration again keeps it. Don't delete rows; use a large number to lift a limit.

create table if not exists public.limits (
  name text primary key,
  max  bigint not null check (max >= 0),
  per  interval, -- null: a total
  note text not null
);
alter table public.limits enable row level security;
revoke all on public.limits from public, anon, authenticated;

insert into public.limits (name, max, per, note) values
  ('invites_hour',              50, '1 hour',   'invitations sent by one person'),
  ('invites_day',              200, '1 day',    'invitations sent by one person'),
  ('invites_project_day',      300, '1 day',    'invitations to one project'),
  ('invites_same_address_day',  10, '1 day',    'invitations by one person to one address; keep it well below the next one'),
  ('invites_address_day',       25, '1 day',    'invitations to one address by anyone'),
  ('projects_hour',             30, '1 hour',   'projects created by one person'),
  ('projects_day',             100, '1 day',    'projects created by one person'),
  ('commits_hour',             300, '1 hour',   'commits by one person'),
  ('commits_day',             2000, '1 day',    'commits by one person'),
  ('commit_files_day',      100000, '1 day',    'files and folders changed in commits by one person'),
  ('username_changes',          10, '30 days',  'names given up by one person; each is on hold for 90 days'),
  ('live_edits_minute',       1200, '1 minute', 'live edits by one person in one file; one over 32 KB counts once per started 32 KB'),
  ('projects_owned',           500, null, 'projects of one owner'),
  ('project_bytes',      524288000, null, 'one project: contents of all versions of its files, each stored once, and its history'),
  ('owner_bytes',       2147483648, null, 'the same for all projects of one owner'),
  ('project_drafts',          2000, null, 'live drafts in one project'),
  ('project_draft_bytes', 268435456, null, 'live drafts in one project, each rounded up to 64 KB'),
  ('owner_draft_bytes',  1073741824, null, 'the same for all projects of one owner'),
  ('avatar_files',              20, null, 'files in one person''s avatar folder')
on conflict (name) do nothing;

create or replace function public.limit_max(p_name text) returns bigint
language plpgsql stable security definer set search_path = '' as $$
declare
  v_max bigint;
begin
  select l.max into strict v_max from public.limits l where l.name = p_name;
  return v_max;
end
$$;

-- 2. Counting how often --------------------------------------------------------
-- One row per limit and person (or project, or address). The first use opens a window; when
-- it is over, the next use opens a new one.

create table if not exists public.rate_counters (
  name       text        not null,
  subject    text        not null,
  expires_at timestamptz not null,
  used       bigint      not null,
  primary key (name, subject)
);
create index if not exists rate_counters_expires_at_idx on public.rate_counters (expires_at);
alter table public.rate_counters enable row level security;
revoke all on public.rate_counters from public, anon, authenticated;

-- Counts p_amount uses, or raises PT429 with p_message.
--
-- The row stays locked until the caller's transaction ends, so parallel requests are counted
-- one after the other. When this raises, or the caller fails later on, the count is rolled
-- back too: only what succeeded is counted, and being refused never prolongs the wait.
create or replace function public.check_rate(
  p_name text, p_subject text, p_message text, p_amount bigint default 1
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_limit public.limits;
  v_used  bigint;
begin
  select * into strict v_limit from public.limits l where l.name = p_name;
  insert into public.rate_counters as c (name, subject, expires_at, used)
  values (p_name, p_subject, now() + v_limit.per, p_amount)
  on conflict (name, subject) do update
     set used       = case when c.expires_at > now() then c.used + excluded.used else excluded.used end,
         expires_at = case when c.expires_at > now() then c.expires_at else excluded.expires_at end
  returning c.used into v_used;
  if v_used > v_limit.max then
    raise exception '%', p_message using errcode = 'PT429';
  end if;
end
$$;

-- Clears old counters. Only new rows make the table grow, and each of them removes up to ten
-- expired ones. Deferred to the end of the transaction, when it can't be waiting for anything
-- else while others wait for the rows it deletes.
create or replace function public.clean_rate_counters() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.rate_counters c
   where (c.name, c.subject) in (select o.name, o.subject
                                   from public.rate_counters o
                                  where o.expires_at <= now()
                                  order by o.expires_at
                                  limit 10
                                    for update skip locked);
  return null;
end
$$;
drop trigger if exists clean_rate_counters on public.rate_counters;
create constraint trigger clean_rate_counters after insert on public.rate_counters
  deferrable initially deferred
  for each row execute function public.clean_rate_counters();

-- 3. Invitations ----------------------------------------------------------------
-- They send email to strangers, who can be reached by many accounts and projects.
--
-- What a refusal gives away: the caller's own limits come first, before anything is looked up.
-- The limits shared with others are checked only for admins of the project, so nobody else can
-- use them to ask about an address. All refusals have the same text. Accounts play no part in
-- any of them. An admin who knows their own numbers can still conclude that a shared limit was
-- reached. That can't be avoided if several accounts together are to be stopped, but since one
-- person can invite an address only 10 times of the 25, a single account learns nothing unless
-- others invited the address at least 16 times that day.

-- The mailbox behind an address, as far as one can tell, so that ann+1@… and ann+2@… count as
-- one. Hashed, because addresses of strangers shouldn't lie around in a table of counters.
create or replace function public.mailbox_key(p_email text) returns text
language sql immutable security definer set search_path = '' as $$
  select encode(sha256(convert_to(
           case when m.domain in ('gmail.com', 'googlemail.com') then replace(m.name, '.', '') || '@gmail.com'
                else m.name || '@' || m.domain end, 'UTF8')), 'hex')
    from (select regexp_replace(split_part(a.address, '@', 1), '(.)\+.*$', '\1') as name,
                 split_part(a.address, '@', 2) as domain
            from (select lower(btrim(p_email) collate "C") as address) a) m
$$;

-- As in 0008, plus the two blocks marked "Limits".
create or replace function public.invite_member(p_project_id uuid, p_username text, p_email text, p_role text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_owner  uuid;
  v_user   uuid;
  v_email  text;
  v_id     uuid;
  v_status text;
  v_too_many constant text := 'Too many invitations. Try again later.';
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = 'PT401';
  end if;
  -- Limits on the caller, before anything is looked up.
  perform public.check_rate(l, auth.uid()::text, v_too_many) from unnest(array['invites_hour', 'invites_day']) l;

  if not public.can_read_project(p_project_id) then
    raise exception 'project not found' using errcode = 'PT404';
  end if;
  if not public.can_admin_project(p_project_id) then
    raise exception 'only admins can invite people' using errcode = 'PT403';
  end if;
  if p_role is null or p_role not in ('read', 'write', 'admin') then
    raise exception 'role must be read, write or admin' using errcode = 'PT400';
  end if;
  if (p_username is null) = (p_email is null) then
    raise exception 'give either a username or an email address' using errcode = 'PT400';
  end if;

  -- Limits shared with others, before looking at who is invited.
  perform public.check_rate('invites_project_day', p_project_id::text, v_too_many);
  if p_email is not null then
    perform public.check_rate('invites_same_address_day', auth.uid() || ' ' || public.mailbox_key(p_email), v_too_many);
    perform public.check_rate('invites_address_day', public.mailbox_key(p_email), v_too_many);
  end if;

  if p_username is not null then
    select p.created_by into v_owner from public.projects p where p.id = p_project_id;
    select u.id into v_user from public.users u where u.name = lower(btrim(p_username));
    if v_user is null then
      raise exception 'user not found' using errcode = 'PT404';
    end if;
    if v_user = v_owner then
      raise exception 'the owner cannot be invited' using errcode = 'PT400';
    end if;
    select m.id, m."invitationStatus" into v_id, v_status
      from public.project_members m
     where m.project_id = p_project_id and m.user_id = v_user
       for update;
  else
    v_email := lower(btrim(p_email) collate "C");
    -- One plain address. No spaces, commas, quotes, brackets or line breaks, which could
    -- add recipients or headers to the email.
    if length(v_email) > 254
       or v_email !~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]{1,64}@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' then
      raise exception 'invalid email address' using errcode = 'PT400';
    end if;
    if exists (select 1 from auth.users u where u.id = auth.uid() and lower(u.email collate "C") = v_email) then
      raise exception 'you cannot invite yourself' using errcode = 'PT400';
    end if;
    -- Do not compare the address with other accounts here: any difference in the answer
    -- would tell the caller whose address it is.
    select m.id, m."invitationStatus" into v_id, v_status
      from public.project_members m
     where m.project_id = p_project_id and lower(m.invited_email) = v_email
       for update;
  end if;

  if v_status in ('invited', 'accepted') then
    raise exception 'already a member or invited' using errcode = 'PT409';
  end if;

  if v_id is not null then -- declined earlier
    update public.project_members
       set role = p_role, "invitationStatus" = 'invited', invited_by = auth.uid(),
           invited_at = now(), joined_at = null, updated_at = now()
     where id = v_id;
  else
    begin
      insert into public.project_members
        (project_id, user_id, invited_email, role, "invitationStatus", invited_by, invited_at, updated_at)
      values
        (p_project_id, v_user, v_email, p_role, 'invited', auth.uid(), now(), now())
      returning id into v_id;
    exception when unique_violation then -- invited by someone else at the same moment
      raise exception 'already a member or invited' using errcode = 'PT409';
    end;
  end if;
  return v_id;
end
$$;

-- 4. Projects and commits -------------------------------------------------------

create or replace function public.limit_projects() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  perform public.check_rate(l, new.created_by::text, 'You have created too many projects. Try again later.')
     from unnest(array['projects_hour', 'projects_day']) l;
  -- Exact, because the counters above let only one request per owner through at a time.
  if (select count(*) from public.projects p where p.created_by = new.created_by) >= public.limit_max('projects_owned') then
    raise exception 'You can own at most % projects. Delete one you no longer need first.', public.limit_max('projects_owned')
      using errcode = 'PT413';
  end if;
  return new;
end
$$;
create or replace trigger limit_projects before insert on public.projects
  for each row execute function public.limit_projects();

create or replace function public.limit_commits() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null then
    perform public.check_rate(l, auth.uid()::text, 'You have made too many commits. Try again later.')
       from unnest(array['commits_hour', 'commits_day']) l;
  end if;
  return new;
end
$$;
create or replace trigger limit_commits before insert on public.commits
  for each row execute function public.limit_commits();

-- 5. Stored contents --------------------------------------------------------------

-- Size of a project's blobs and of its history. Both are deleted only together with the project.
create table if not exists public.project_storage (
  project_id    uuid   primary key references public.projects (id) on delete cascade,
  bytes         bigint not null default 0,
  checked_bytes bigint not null default 0 -- as of the last commit; the present one added the rest
);
alter table public.project_storage enable row level security;
revoke all on public.project_storage from public, anon, authenticated;

-- The project is locked by whoever adds blobs, so nobody else is waiting for this row.
create or replace function public.count_blob() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.project_storage as s (project_id, bytes) values (new.project_id, new.size)
  on conflict (project_id) do update set bytes = s.bytes + excluded.bytes;
  return null;
end
$$;
create or replace trigger count_blob after insert on public.blobs
  for each row execute function public.count_blob();

-- What the history takes up besides the blobs, roughly: the rows of one commit in commits,
-- file_tree and file_changes with their indexes. Together they hold a path about six times.
create or replace function public.history_bytes(p_commit_id uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select 500 + coalesce((select octet_length(c.message) from public.commits c where c.id = p_commit_id), 0)
             + (select coalesce(sum(500 + 6 * octet_length(f.path)), 0) from public.file_tree f where f.commit_id = p_commit_id)
$$;

-- After the trigger exists, which keeps other writers out until this migration is done.
insert into public.project_storage as s (project_id, bytes, checked_bytes)
select p.id, t.bytes, t.bytes
  from public.projects p
 cross join lateral (
   select (select coalesce(sum(b.size), 0) from public.blobs b where b.project_id = p.id)
        + (select coalesce(sum(500 + octet_length(c.message)), 0) from public.commits c where c.project_id = p.id)
        + (select coalesce(sum(500 + 6 * octet_length(f.path)), 0) from public.file_tree f where f.project_id = p.id) as bytes) t
 where t.bytes > 0
on conflict (project_id) do update set bytes = excluded.bytes, checked_bytes = excluded.checked_bytes
 where (s.bytes, s.checked_bytes) is distinct from (excluded.bytes, excluded.checked_bytes);

-- Moving the head is the last thing that create_commit and create_project do, so the lock on
-- the owner is held only for a moment.
create or replace function public.limit_storage() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_bytes bigint;
begin
  if auth.uid() is not null then
    perform public.check_rate('commit_files_day', auth.uid()::text, 'You have changed too many files. Try again later.',
                              (select count(*) from public.file_tree f where f.commit_id = new.head_commit_id));
  end if;

  insert into public.project_storage as s (project_id, bytes) values (new.id, public.history_bytes(new.head_commit_id))
  on conflict (project_id) do update set bytes = s.bytes + excluded.bytes;
  update public.project_storage s set checked_bytes = s.bytes where s.project_id = new.id
  returning s.bytes into v_bytes;
  -- Deleting files is always possible, and so is creating a project without any.
  if auth.uid() is null
     or not exists (select 1 from public.file_tree f where f.commit_id = new.head_commit_id and not f.is_deleted) then
    return null;
  end if;

  if v_bytes > public.limit_max('project_bytes') then
    raise exception 'This project has reached its storage limit of % MB, which includes all earlier versions of its files.',
      public.limit_max('project_bytes') / 1048576 using errcode = 'PT413';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('colab storage ' || new.created_by, 0));
  if (select sum(s.bytes) from public.projects p join public.project_storage s on s.project_id = p.id
       where p.created_by = new.created_by) > public.limit_max('owner_bytes') then
    raise exception 'The projects of this owner have reached their storage limit of % MB. Deleting a project frees its space.',
      public.limit_max('owner_bytes') / 1048576 using errcode = 'PT413';
  end if;
  return null;
end
$$;
create or replace trigger limit_storage after update of head_commit_id on public.projects
  for each row when (new.head_commit_id is not null and new.head_commit_id is distinct from old.head_commit_id)
  execute function public.limit_storage();

-- 6. Usernames --------------------------------------------------------------------
-- Choosing the first one, or one after having none, puts nothing on hold and isn't counted.

create or replace function public.limit_username_changes() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null then
    perform public.check_rate('username_changes', new.id::text, 'You have changed your username too often. Try again later.');
  end if;
  return null;
end
$$;
create or replace trigger limit_username_changes after update on public.users
  for each row when (old.name is not null and new.name is distinct from old.name)
  execute function public.limit_username_changes();

-- 7. Avatars ----------------------------------------------------------------------
-- How many files there are, not how often one is uploaded: Storage tries the insert under this
-- policy in a transaction that it rolls back, so nothing could be counted here. For the same
-- reason uploads at the same moment can exceed the limit by a few.

create or replace function public.can_add_avatar() returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_folder text := auth.uid() || '/'; -- a variable, so that the planner can use an index on the name
begin
  return (select count(*) from storage.objects o
           where o.bucket_id = 'avatars' and o.name ^@ v_folder) < public.limit_max('avatar_files');
end
$$;

drop policy if exists "colab_limit_avatar_files" on storage.objects;
create policy "colab_limit_avatar_files" on storage.objects
  as restrictive for insert to authenticated
  with check (bucket_id is distinct from 'avatars' or public.can_add_avatar());

-- 8. Live editing -------------------------------------------------------------------
-- collab_push runs all the time, so it takes no lock and writes no row that it didn't before:
-- its rate is kept in the caller's collab_editors row and the size in the draft's own row.
-- Only when a draft has grown by another 64 KB are the project's drafts added up.

alter table public.collab_docs
  add column if not exists log_bytes bigint not null default 0,            -- size of its collab_updates
  add column if not exists opened_at timestamptz not null default now();   -- when this draft began
alter table public.collab_docs
  add column if not exists size_steps bigint                               -- 64 KB each; null: no draft
    generated always as ((octet_length(snapshot) + log_bytes + 65535) / 65536) stored;
alter table public.collab_editors
  add column if not exists used integer not null default 0,                -- see live_edits_minute
  add column if not exists used_until timestamptz not null default '-infinity';
create index if not exists collab_docs_live_idx on public.collab_docs (project_id) where snapshot is not null;

update public.collab_docs d
   set log_bytes = u.bytes
  from (select d2.project_id, d2.path,
               (select coalesce(sum(octet_length(x.data)), 0) from public.collab_updates x
                 where x.project_id = d2.project_id and x.path = d2.path) as bytes
          from public.collab_docs d2) u
 where u.project_id = d.project_id and u.path = d.path and d.log_bytes <> u.bytes;

create or replace function public.track_draft() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.log_bytes := 0;
  new.opened_at := now();
  return new;
end
$$;
create or replace trigger track_draft before update on public.collab_docs
  for each row when ((old.snapshot is null) <> (new.snapshot is null))
  execute function public.track_draft();

-- Drafts stay after a commit, so that people can go on typing. When a limit is reached, those
-- that hold nothing uncommitted and were idle for a day are ended first, the way create_commit
-- ends them: a client that still has one open gets 'stale generation' and opens it again.
create or replace function public.limit_drafts() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_owner  uuid;
  v_is_new boolean := true;
  v_error  text;
  v_count  bigint;
  v_steps  bigint;
begin
  if auth.uid() is null then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    v_is_new := old.snapshot is null;
  end if;
  select p.created_by into v_owner from public.projects p where p.id = new.project_id;
  perform pg_advisory_xact_lock(hashtextextended('colab drafts ' || coalesce(v_owner, new.project_id), 0));

  for attempt in 1..2 loop
    v_error := null;
    select count(*), sum(d.size_steps) into v_count, v_steps
      from public.collab_docs d where d.project_id = new.project_id and d.snapshot is not null;
    if v_is_new and v_count > public.limit_max('project_drafts') then
      v_error := 'Too many files of this project have live edits. Commit some of them first.';
    elsif v_steps * 65536 > public.limit_max('project_draft_bytes') then
      v_error := 'The live edits in this project take up too much space. Commit some of them first.';
    else
      select sum(d.size_steps) into v_steps
        from public.projects p
        join public.collab_docs d on d.project_id = p.id and d.snapshot is not null
       where p.created_by = v_owner;
      if v_steps * 65536 > public.limit_max('owner_draft_bytes') then
        v_error := 'The live edits in the projects of this owner take up too much space. Commit some of them first.';
      end if;
    end if;
    exit when v_error is null;
    if attempt = 2 then
      raise exception '%', v_error using errcode = 'PT413';
    end if;

    -- Skips locked rows instead of waiting for them, which could be a deadlock.
    with idle as (
      select d.project_id, d.path
        from public.collab_docs d
       where d.project_id in (select p.id from public.projects p where p.id = new.project_id or p.created_by = v_owner)
         and d.snapshot is not null and d.seq <= d.saved_seq
         and greatest(d.opened_at, d.edited_at) < now() - interval '1 day'
         for update skip locked
    ), no_log as (
      delete from public.collab_updates u using idle where u.project_id = idle.project_id and u.path = idle.path
    ), no_editors as (
      delete from public.collab_editors e using idle where e.project_id = idle.project_id and e.path = idle.path
    )
    update public.collab_docs d
       set generation = d.generation + 1, snapshot = null, snapshot_seq = 0, seq = 0, saved_seq = 0,
           log_size = 0, base_blob_sha = null, edited_at = null
      from idle
     where d.project_id = idle.project_id and d.path = idle.path;
  end loop;
  return null;
end
$$;
create or replace trigger limit_new_draft after insert on public.collab_docs
  for each row when (new.snapshot is not null) execute function public.limit_drafts();
create or replace trigger limit_draft_growth after update on public.collab_docs
  for each row when (new.size_steps > coalesce(old.size_steps, 0)) execute function public.limit_drafts();

-- Records that the caller wrote p_size units of 32 KB to a draft that they have locked.
-- p_seq is the entry they added, or 0.
create or replace function public.collab_spend(p_project_id uuid, p_path text, p_seq bigint, p_size integer)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_limit public.limits;
  v_used  integer;
begin
  select * into strict v_limit from public.limits l where l.name = 'live_edits_minute';
  insert into public.collab_editors as e (project_id, path, user_id, last_seq, used, used_until)
  values (p_project_id, p_path, auth.uid(), p_seq, p_size, now() + v_limit.per)
  on conflict (project_id, path, user_id) do update
     set last_seq   = greatest(e.last_seq, excluded.last_seq),
         used       = case when e.used_until > now() then e.used + excluded.used else excluded.used end,
         used_until = case when e.used_until > now() then e.used_until else excluded.used_until end
  returning e.used into v_used;
  if v_used > v_limit.max then
    raise exception 'You are sending live edits too fast. Try again in a minute.' using errcode = 'PT429';
  end if;
end
$$;

-- As in 0007, except that collab_spend writes the collab_editors row, and log_bytes.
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
  perform public.collab_spend(p_project_id, p_path, v_doc.seq + 1, v_size);
  update public.collab_docs d
     set seq = v_doc.seq + 1, log_size = v_doc.log_size + v_size, edited_at = now(),
         log_bytes = d.log_bytes + octet_length(v_data)
   where d.project_id = p_project_id and d.path = p_path;
  return jsonb_build_object('seq', v_doc.seq + 1, 'logLength', v_doc.log_size + v_size);
end
$$;

-- As in 0007, plus collab_spend (a snapshot can be 8 MB) and log_bytes.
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
  perform public.collab_spend(p_project_id, p_path, 0, (octet_length(v_snapshot) + 32767) / 32768);

  delete from public.collab_updates u
   where u.project_id = p_project_id and u.path = p_path and u.seq <= p_through_seq;
  update public.collab_docs d
     set snapshot = v_snapshot, snapshot_seq = p_through_seq,
         (log_size, log_bytes) = (select coalesce(sum((octet_length(u.data) + 32767) / 32768), 0),
                                         coalesce(sum(octet_length(u.data)), 0)
                                    from public.collab_updates u
                                   where u.project_id = p_project_id and u.path = p_path)
   where d.project_id = p_project_id and d.path = p_path;
end
$$;

-- 9. Text that can be written directly ------------------------------------------------
-- The app allows far less; this only stops megabytes from being put into a profile or a
-- description through the API. Triggers rather than constraints: those would also refuse
-- unrelated changes to old rows that are longer.

create or replace function public.limit_text() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and octet_length(to_jsonb(new) ->> tg_argv[0]) > tg_argv[1]::integer
     and (tg_op = 'INSERT' or to_jsonb(new) -> tg_argv[0] is distinct from to_jsonb(old) -> tg_argv[0]) then
    raise exception 'This text is too long.' using errcode = 'PT413';
  end if;
  return new;
end
$$;
create or replace trigger limit_user_description before update of description on public.users
  for each row execute function public.limit_text('description', '4000');
create or replace trigger limit_user_links before update of links on public.users
  for each row execute function public.limit_text('links', '65536');
create or replace trigger limit_user_avatar before update of avatar on public.users
  for each row execute function public.limit_text('avatar', '4000');
create or replace trigger limit_project_description before insert or update of description on public.projects
  for each row execute function public.limit_text('description', '4000');

-- 10. What estimates give away -------------------------------------------------------------
-- The API answers "Prefer: count=planned" with the planner's estimate of how many rows match a
-- filter. It comes from statistics on the whole table, before row-level security: by asking for
-- "path like 'a%'" and so on, anybody could spell out paths in private projects. So keep no
-- statistics on columns with texts of users. The queries on them all go through indexes that
-- begin with the project or the commit, and don't need any.
do $$
declare
  c record;
  v_triggers text[];
  v_sql text;
begin
  for c in
    select a.attrelid::regclass as tab, a.attrelid, a.attname, a.attnum, a.attstattarget,
           format_type(a.atttypid, a.atttypmod) as type,
           exists (select 1 from pg_catalog.pg_stats s
                    where s.schemaname = 'public' and s.tablename = t.tab and s.attname = a.attname) as has_statistics
      from (values ('projects', array['name', 'description', 'readme']),
                   ('commits', array['message']),
                   ('file_tree', array['path', 'name', 'content', 'extension', 'mime_type', 'blob_sha']),
                   ('file_changes', array['old_path', 'new_path', 'old_content', 'new_content', 'old_blob_sha', 'new_blob_sha']),
                   ('blobs', array['sha256', 'content'])) t (tab, cols)
      join pg_catalog.pg_attribute a on a.attrelid = to_regclass('public.' || t.tab) and a.attname = any (t.cols)
     where not a.attisdropped
  loop
    if c.attstattarget is distinct from 0 then
      execute format('alter table %s alter column %I set statistics 0', c.tab, c.attname);
    end if;
    -- That only stops new ones from being collected. Changing the type, even to the same one,
    -- removes those that exist. It is refused while a trigger is "of" the column.
    if c.has_statistics then
      select coalesce(array_agg(pg_catalog.pg_get_triggerdef(g.oid)), '{}') into v_triggers
        from pg_catalog.pg_trigger g
       where g.tgrelid = c.attrelid and not g.tgisinternal and c.attnum = any (g.tgattr::int2[]);
      for v_sql in select format('drop trigger %I on %s', g.tgname, c.tab)
                     from pg_catalog.pg_trigger g
                    where g.tgrelid = c.attrelid and not g.tgisinternal and c.attnum = any (g.tgattr::int2[]) loop
        execute v_sql;
      end loop;
      execute format('alter table %s alter column %I type %s', c.tab, c.attname, c.type);
      foreach v_sql in array v_triggers loop
        execute v_sql;
      end loop;
    end if;
  end loop;
end
$$;

-- 11. Who may call them ---------------------------------------------------------------

revoke all on function
  public.limit_max(text), public.check_rate(text, text, text, bigint), public.clean_rate_counters(),
  public.mailbox_key(text), public.limit_projects(), public.limit_commits(), public.count_blob(), public.history_bytes(uuid),
  public.limit_storage(), public.limit_username_changes(), public.can_add_avatar(),
  public.limit_text(), public.track_draft(), public.limit_drafts(), public.collab_spend(uuid, text, bigint, integer),
  public.invite_member(uuid, text, text, text),
  public.collab_push(uuid, text, integer, text),
  public.collab_compact(uuid, text, integer, text, bigint)
from public, anon, authenticated;
grant execute on function
  public.can_add_avatar(), -- used by a policy; only tells whether there is room in the caller's own folder
  public.invite_member(uuid, text, text, text),
  public.collab_push(uuid, text, integer, text),
  public.collab_compact(uuid, text, integer, text, bigint)
to authenticated;
