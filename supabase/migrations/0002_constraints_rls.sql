-- Constraints, commit numbering, name rules, access helpers, privileges and
-- row-level security for the core tables. Spec: docs/wave1-contract.md.
--
-- Safe to run on the existing database, and safe to run again. It must run in a
-- single transaction (the Supabase SQL editor and CLI, and scripts/db-test.sh, do
-- this), so that it applies completely or not at all.
--
-- It stops with a readable message, before changing anything, if the existing rows
-- contain duplicates or member roles that only the owner can sort out.
--
-- WARNING: release it together with 0004, 0005 and the matching app code. The older
-- app writes tables directly and reads users.email, which is forbidden from here on.

-- 1. Existing data that needs a human decision --------------------------------

do $$
declare
  problems text := '';
  found    text;
begin
  select string_agg(format('  %s: user ids %s', n, ids), E'\n' order by n) into found
    from (select lower(name) as n, string_agg(id::text, ', ' order by id) as ids
            from public.users where name is not null
           group by lower(name) having count(*) > 1) d;
  if found is not null then
    problems := problems || E'\nDuplicate usernames (compared in lowercase):\n' || found;
  end if;

  select string_agg(format('  %s of owner %s: project ids %s', n, created_by, ids), E'\n' order by n) into found
    from (select created_by, lower(name) as n, string_agg(id::text, ', ' order by id) as ids
            from public.projects where name is not null and created_by is not null
           group by created_by, lower(name) having count(*) > 1) d;
  if found is not null then
    problems := problems || E'\nDuplicate project names for one owner (compared in lowercase):\n' || found;
  end if;

  select string_agg(format('  project %s, user %s: project_members ids %s', project_id, user_id, ids), E'\n') into found
    from (select project_id, user_id, string_agg(id::text, ', ' order by id) as ids
            from public.project_members where project_id is not null and user_id is not null
           group by project_id, user_id having count(*) > 1) d;
  if found is not null then
    problems := problems || E'\nDuplicate project members:\n' || found;
  end if;

  -- The project owner's own row is fixed below; it is an admin whatever it says.
  select string_agg(format('  %L in project_members id %s', m.role, m.id), E'\n') into found
    from public.project_members m
    left join public.projects p on p.id = m.project_id
   where m.role not in ('read', 'write', 'admin')
     and m.user_id is distinct from p.created_by;
  if found is not null then
    problems := problems || E'\nMember roles other than read, write or admin:\n' || found;
  end if;

  if problems <> '' then
    raise exception E'Migration 0002 stopped, nothing was changed. Fix these rows and run it again:%', problems;
  end if;
end
$$;

-- 2. Columns ------------------------------------------------------------------

alter table public.projects  add column if not exists head_commit_id uuid references public.commits (id) on delete set null;
-- Numbers commits 1,2,3… per project. The only ordering of history.
alter table public.commits   add column if not exists seq bigint;
-- Copy of the commit's seq.
alter table public.file_tree add column if not exists commit_seq bigint;

-- 3. Clean up and backfill ----------------------------------------------------

-- Checks made by hand on these two columns could reject the values used below.
do $$
declare
  c record;
begin
  for c in
    select con.conname
      from pg_constraint con
      join pg_attribute a on a.attrelid = con.conrelid and con.conkey = array[a.attnum]
     where con.conrelid = 'public.project_members'::regclass
       and con.contype = 'c'
       and a.attname in ('role', 'invitationStatus')
  loop
    execute format('alter table public.project_members drop constraint %I', c.conname);
  end loop;
end
$$;

update public.users set name = lower(name) where name <> lower(name);

update public.project_members m
   set role = 'admin'
  from public.projects p
 where p.id = m.project_id and p.created_by = m.user_id
   and (m.role is null or m.role not in ('read', 'write', 'admin'));
update public.project_members set role = 'read' where role is null;

-- Only commits without a number get one, after any existing numbers, so running
-- this again never renumbers.
update public.commits c
   set seq = n.seq
  from (select id,
               row_number() over (partition by project_id order by committed_at, created_at, id)
                 + coalesce((select max(x.seq) from public.commits x where x.project_id = t.project_id), 0) as seq
          from public.commits t
         where t.seq is null) n
 where n.id = c.id;
alter table public.commits alter column seq set not null;

update public.file_tree f
   set commit_seq = c.seq
  from public.commits c
 where c.id = f.commit_id and f.commit_seq is null;
alter table public.file_tree alter column commit_seq set not null;

update public.projects p
   set head_commit_id = (select c.id from public.commits c where c.project_id = p.id order by c.seq desc limit 1)
 where p.head_commit_id is null
   and exists (select 1 from public.commits c where c.project_id = p.id);

-- 4. Constraints and indexes --------------------------------------------------

alter table public.project_members
  add constraint project_members_role_check check (role in ('read', 'write', 'admin'));

create unique index if not exists users_name_key on public.users (name);
create unique index if not exists projects_created_by_lower_name_key on public.projects (created_by, lower(name));
create unique index if not exists project_members_project_id_user_id_key on public.project_members (project_id, user_id);
create unique index if not exists commits_project_seq_key on public.commits (project_id, seq);
create index if not exists file_tree_project_path_seq_idx on public.file_tree (project_id, path, commit_seq desc);
-- For the foreign keys. Without them, deleting a project reads these tables once per deleted row.
create index if not exists file_changes_file_id_idx on public.file_changes (file_id);
create index if not exists commits_parent_commit_id_idx on public.commits (parent_commit_id);
create index if not exists commits_committer_id_idx on public.commits (committer_id);
create index if not exists projects_head_commit_id_idx on public.projects (head_commit_id);

-- 5. Name rules ---------------------------------------------------------------
-- Triggers rather than checks, so a row with an old-style name can still have its
-- other columns updated.

create table if not exists public.reserved_names (name text primary key);
insert into public.reserved_names (name) values
  ('api'), ('auth'), ('login'), ('create-account'), ('forgot-password'), ('reset-password'),
  ('profile'), ('projects'), ('new-project'), ('invites'), ('u'), ('settings'), ('admin'),
  ('_next'), ('static'), ('public'), ('support'), ('help'), ('about'), ('pricing'),
  ('security'), ('www'), ('null'), ('undefined')
on conflict do nothing;

create or replace function public.check_username() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.name is null or (tg_op = 'UPDATE' and new.name is not distinct from old.name) then
    return new;
  end if;
  if new.name !~ '^[a-z0-9_-]{3,20}$' then
    raise exception 'username must be 3 to 20 characters: lowercase letters, digits, "-" or "_"'
      using errcode = 'PT400';
  end if;
  if exists (select 1 from public.reserved_names r where r.name = new.name) then
    raise exception 'username is reserved' using errcode = 'PT409';
  end if;
  return new;
end
$$;

create or replace function public.check_project_name() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.name is not distinct from old.name then
    return new;
  end if;
  if new.name is null
     or new.name !~ '^[A-Za-z0-9._-]{1,100}$'
     or new.name like '.%'
     or new.name like '%.git' then
    raise exception 'project name must be 1 to 100 letters, digits, ".", "-" or "_", not start with "." and not end in ".git"'
      using errcode = 'PT400';
  end if;
  return new;
end
$$;

drop trigger if exists check_username on public.users;
create trigger check_username before insert or update on public.users
  for each row execute function public.check_username();

drop trigger if exists check_project_name on public.projects;
create trigger check_project_name before insert or update on public.projects
  for each row execute function public.check_project_name();

-- 6. Access helpers -----------------------------------------------------------
-- Security definer, so that policies on projects and project_members can use them
-- without triggering each other's policies in a loop.

create or replace function public.project_role(p_project_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case
           when p.created_by = auth.uid() then 'owner'
           else (select m.role
                   from public.project_members m
                  where m.project_id = p.id
                    and m.user_id = auth.uid()
                    and m."invitationStatus" = 'accepted')
         end
    from public.projects p
   where p.id = p_project_id
$$;

create or replace function public.can_read_project(p_project_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select p.is_public from public.projects p where p.id = p_project_id), false)
      or public.project_role(p_project_id) is not null
$$;

create or replace function public.can_write_project(p_project_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.project_role(p_project_id) in ('owner', 'admin', 'write'), false)
$$;

create or replace function public.can_admin_project(p_project_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.project_role(p_project_id) in ('owner', 'admin'), false)
$$;

create or replace function public.respond_to_invite(p_project_id uuid, p_accept boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = 'PT401';
  end if;
  update public.project_members
     set "invitationStatus" = case when p_accept then 'accepted' else 'declined' end,
         joined_at = case when p_accept then now() end,
         updated_at = now()
   where project_id = p_project_id
     and user_id = auth.uid()
     and "invitationStatus" = 'invited';
  if not found then
    raise exception 'no pending invitation' using errcode = 'PT404';
  end if;
end
$$;

-- Only the invitee can accept. Users who are subject to RLS (that is, who write to
-- the table directly) can never move a row to 'accepted'; respond_to_invite and
-- create_project can, because they run as the table owner. This function has to be
-- security invoker to see which of the two it is.
create or replace function public.check_member_consent() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new."invitationStatus" = 'accepted'
     and (tg_op = 'INSERT'
          or old."invitationStatus" is distinct from 'accepted'
          or new.user_id is distinct from old.user_id
          or new.project_id is distinct from old.project_id)
     and row_security_active(tg_relid) then
    raise exception 'only the invited person can accept an invitation' using errcode = 'PT403';
  end if;
  return new;
end
$$;

drop trigger if exists check_member_consent on public.project_members;
create trigger check_member_consent before insert or update on public.project_members
  for each row execute function public.check_member_consent();

revoke all on function
  public.check_username(), public.check_project_name(), public.check_member_consent(),
  public.project_role(uuid), public.can_read_project(uuid), public.can_write_project(uuid),
  public.can_admin_project(uuid), public.respond_to_invite(uuid, boolean)
from public, anon, authenticated;
grant execute on function
  public.project_role(uuid), public.can_read_project(uuid), public.can_write_project(uuid),
  public.can_admin_project(uuid)
to anon, authenticated;
grant execute on function public.respond_to_invite(uuid, boolean) to authenticated;

-- 7. Close everything ---------------------------------------------------------

do $$
declare
  t text;
  r record;
begin
  -- Policies are combined with OR, so a forgotten permissive one would defeat ours.
  for r in
    select policyname, tablename from pg_policies
     where schemaname = 'public'
       and tablename in ('users', 'projects', 'project_members', 'commits', 'file_tree',
                         'file_changes', 'reserved_names')
  loop
    execute format('drop policy %I on public.%I', r.policyname, r.tablename);
  end loop;

  -- Our tables, plus the old task board (in case the owner skips 0003).
  foreach t in array array[
    'users', 'projects', 'project_members', 'commits', 'file_tree', 'file_changes', 'reserved_names',
    'activities', 'comments', 'labels', 'priorities', 'sizes', 'statuses', 'tasks',
    'task_assignees', 'task_labels'
  ] loop
    if to_regclass('public.' || t) is not null then
      execute format('alter table public.%I enable row level security', t);
      execute format('revoke all on public.%I from public, anon, authenticated', t);
    end if;
  end loop;

  -- Any other table that was left without RLS was open to everyone. Tables that
  -- already have RLS (including those of later migrations) are left alone.
  for r in
    select c.relname from pg_class c
     where c.relnamespace = 'public'::regnamespace
       and c.relkind in ('r', 'p')
       and not c.relrowsecurity
       and not exists (select 1 from pg_depend d
                        where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
  loop
    raise notice 'closing table public.%, which had no row-level security', r.relname;
    execute format('alter table public.%I enable row level security', r.relname);
    execute format('revoke all on public.%I from public, anon, authenticated', r.relname);
  end loop;

  -- Functions that earlier versions of the app called. If they still exist they may
  -- write history or read files without any check.
  for r in
    select p.oid::regprocedure as sig from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('create_commit_with_changes', 'get_project_files_at_commit')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.sig);
  end loop;
end
$$;

-- 8. Grants: which columns ----------------------------------------------------

-- Everything except email. A column added later has to be granted explicitly.
grant select (id, created_at, name, description, avatar, updated_at, links, provider)
  on public.users to anon, authenticated;
grant update (name, description, avatar, links, updated_at) on public.users to authenticated;

grant select on public.projects to anon, authenticated;
grant update (name, description, is_public, closed, updated_at), delete on public.projects to authenticated;

grant select on public.project_members to anon, authenticated;
grant insert, delete, update (role, "invitationStatus", invited_at, joined_at, updated_at)
  on public.project_members to authenticated;

-- History is written only by the security definer functions of 0004.
grant select on public.commits, public.file_tree, public.file_changes to anon, authenticated;

grant select on public.reserved_names to anon, authenticated;

-- 9. Policies: which rows -----------------------------------------------------

create policy users_select on public.users
  for select to anon, authenticated using (true);
create policy users_update_own on public.users
  for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy projects_select on public.projects
  for select to anon, authenticated using (public.can_read_project(id));
create policy projects_update_admin on public.projects
  for update to authenticated
  using (public.can_admin_project(id)) with check (public.can_admin_project(id));
create policy projects_delete_owner on public.projects
  for delete to authenticated using (created_by = (select auth.uid()));

create policy project_members_select on public.project_members
  for select to anon, authenticated
  using (user_id = (select auth.uid()) or public.can_read_project(project_id));
create policy project_members_insert_admin on public.project_members
  for insert to authenticated with check (public.can_admin_project(project_id));
create policy project_members_update_admin on public.project_members
  for update to authenticated
  using (public.can_admin_project(project_id)) with check (public.can_admin_project(project_id));
create policy project_members_delete on public.project_members
  for delete to authenticated
  using (user_id = (select auth.uid()) or public.can_admin_project(project_id));

create policy commits_select on public.commits
  for select to anon, authenticated using (public.can_read_project(project_id));
create policy file_tree_select on public.file_tree
  for select to anon, authenticated using (public.can_read_project(project_id));
create policy file_changes_select on public.file_changes
  for select to anon, authenticated
  using (exists (select 1 from public.commits c
                  where c.id = commit_id and public.can_read_project(c.project_id)));

create policy reserved_names_select on public.reserved_names
  for select to anon, authenticated using (true);

-- 10. Check the result --------------------------------------------------------
-- A grant made by another role survives the revokes above. Fail instead of leaving
-- a hole behind.

do $$
declare
  r text;
  t text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if has_column_privilege(r, 'public.users', 'email', 'select') then
      raise exception 'role % can still read users.email; look for a grant made by another role', r;
    end if;
    foreach t in array array['public.commits', 'public.file_tree', 'public.file_changes'] loop
      if has_table_privilege(r, t, 'delete, truncate') or has_any_column_privilege(r, t, 'insert, update') then
        raise exception 'role % can still write %; look for a grant made by another role', r, t;
      end if;
    end loop;
  end loop;
end
$$;
