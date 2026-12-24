-- Invitations by username or email address. Spec: docs/wave2-contract.md, "Invitations".
--
-- Safe to run on the existing database, and safe to run again. It narrows the grants and
-- policies that 0002 gives on project_members, so after re-running 0002, run this again.
--
-- What an invited address may give away, and to whom:
--   * Only admins of the project see it, through project_invitations.
--   * Inviting an address never looks it up, so the answer is the same whether or not it
--     has an account or belongs to a member.
--   * An account is tied to the address only when its owner accepts. Declining, or
--     answering an invitation by username, leaves the row for the address unconnected.

-- 1. Columns ------------------------------------------------------------------

alter table public.project_members
  -- Lowercase ASCII, see invite_member. Kept after the invitation is accepted.
  add column if not exists invited_email text,
  -- References auth.users, not public.users: with a second foreign key to public.users,
  -- PostgREST would reject the embed "users (...)" on this table as ambiguous.
  add column if not exists invited_by uuid references auth.users (id) on delete set null;

-- "not valid": old rows are not checked.
alter table public.project_members drop constraint if exists project_members_user_or_email_check;
alter table public.project_members
  add constraint project_members_user_or_email_check
  check (user_id is not null or invited_email is not null) not valid;

create unique index if not exists project_members_project_id_lower_invited_email_key
  on public.project_members (project_id, lower(invited_email));
-- For my_invitations.
create index if not exists project_members_user_id_idx on public.project_members (user_id);
create index if not exists project_members_pending_email_idx
  on public.project_members (invited_email) where user_id is null and "invitationStatus" = 'invited';

-- 2. Functions ----------------------------------------------------------------

-- Internal: the caller's email address, or null if they haven't confirmed it. Anyone can
-- sign up with someone else's address, so an unconfirmed one proves nothing.
-- Collation "C" lowercases only A-Z. Others also turn look-alikes such as the Kelvin sign
-- into plain letters, which would let one address pass for another.
create or replace function public.my_verified_email() returns text
language sql stable security definer set search_path = '' as $$
  select lower(u.email collate "C")
    from auth.users u
   where u.id = auth.uid() and u.email_confirmed_at is not null
$$;

create or replace function public.invite_member(p_project_id uuid, p_username text, p_email text, p_role text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_owner  uuid;
  v_user   uuid;
  v_email  text;
  v_id     uuid;
  v_status text;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = 'PT401';
  end if;
  -- A rate limit belongs here, before anything is looked up.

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

create or replace function public.project_invitations(p_project_id uuid)
returns table (id uuid, username text, email text, role text, invited_at timestamptz, invited_by text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.can_read_project(p_project_id) then
    raise exception 'project not found' using errcode = 'PT404';
  end if;
  if not public.can_admin_project(p_project_id) then
    raise exception 'only admins can see invitations' using errcode = 'PT403';
  end if;
  return query
    select m.id, u.name, case when m.user_id is null then m.invited_email end, m.role, m.invited_at, i.name
      from public.project_members m
      left join public.users u on u.id = m.user_id
      left join public.users i on i.id = m.invited_by
     where m.project_id = p_project_id and m."invitationStatus" = 'invited'
     order by m.invited_at desc nulls last, m.id;
end
$$;

-- One row per project. Someone invited both by name and by address sees the first of the
-- two, the same one that respond_to_invite answers.
create or replace function public.my_invitations()
returns table (project_id uuid, project_name text, owner_name text, inviter_name text,
               role text, invited_at timestamptz, by_email boolean)
language sql stable security definer set search_path = '' as $$
  select i.project_id, i.project_name, i.owner_name, i.inviter_name, i.role, i.invited_at, i.by_email
    from (select distinct on (p.id)
                 p.id as project_id, p.name as project_name, o.name as owner_name, b.name as inviter_name,
                 m.role, m.invited_at, m.user_id is null as by_email
            from public.project_members m
            join public.projects p on p.id = m.project_id
            left join public.users o on o.id = p.created_by
            left join public.users b on b.id = m.invited_by
           where m."invitationStatus" = 'invited'
             and (m.user_id = auth.uid()
                  or (m.user_id is null and m.invited_email = (select public.my_verified_email())))
             and public.project_role(p.id) is null -- not a member already
           order by p.id, (m.user_id is null)) i
   order by i.invited_at desc nulls last, i.project_id
$$;

create or replace function public.respond_to_invite(p_project_id uuid, p_accept boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = 'PT401';
  end if;
  if p_accept is null then
    raise exception 'accept must be true or false' using errcode = 'PT400';
  end if;

  if public.project_role(p_project_id) is null then
    select m.id into v_id
      from public.project_members m
     where m.project_id = p_project_id
       and m."invitationStatus" = 'invited'
       and (m.user_id = auth.uid()
            or (m.user_id is null and m.invited_email = public.my_verified_email()))
     order by (m.user_id is null)
     limit 1
       for update;
  end if;
  if v_id is null then
    raise exception 'no pending invitation' using errcode = 'PT404';
  end if;

  if p_accept then
    -- An invitation by username that was declined earlier. One row per person and project.
    delete from public.project_members m
     where m.project_id = p_project_id and m.user_id = auth.uid() and m.id <> v_id;
    update public.project_members
       set user_id = auth.uid(), "invitationStatus" = 'accepted', joined_at = now(), updated_at = now()
     where id = v_id;
  else
    -- Leaves user_id as it is: who declined an invitation by email stays unknown.
    update public.project_members
       set "invitationStatus" = 'declined', joined_at = null, updated_at = now()
     where id = v_id;
  end if;
end
$$;

revoke all on function
  public.my_verified_email(), public.invite_member(uuid, text, text, text),
  public.project_invitations(uuid), public.my_invitations(), public.respond_to_invite(uuid, boolean)
from public, anon, authenticated;
grant execute on function
  public.invite_member(uuid, text, text, text), public.project_invitations(uuid),
  public.my_invitations(), public.respond_to_invite(uuid, boolean)
to authenticated;

-- 3. Grants and policies ------------------------------------------------------

-- Without invited_email and invited_by. "select *" on this table is an error from here on.
revoke all on public.project_members from public, anon, authenticated;
grant select (id, project_id, user_id, role, "invitationStatus", invited_at, joined_at, created_at, updated_at)
  on public.project_members to anon, authenticated;
grant delete, update (role, updated_at) on public.project_members to authenticated;

drop policy if exists project_members_select on public.project_members;
drop policy if exists project_members_insert_admin on public.project_members;
drop policy if exists project_members_update_admin on public.project_members;
drop policy if exists project_members_delete on public.project_members;

create policy project_members_select on public.project_members
  for select to anon, authenticated
  using (user_id = (select auth.uid())
         or ("invitationStatus" = 'accepted' and public.can_read_project(project_id))
         or public.can_admin_project(project_id));

-- The owner's own row can be neither changed nor removed. (Deleting the project still
-- removes it.) Everyone who gets as far as the "not exists" can read the project.
create policy project_members_update_admin on public.project_members
  for update to authenticated
  using (public.can_admin_project(project_id)
         and not exists (select 1 from public.projects p
                          where p.id = project_members.project_id and p.created_by = project_members.user_id))
  with check (public.can_admin_project(project_id));
create policy project_members_delete on public.project_members
  for delete to authenticated
  using ((user_id = (select auth.uid()) or public.can_admin_project(project_id))
         and not exists (select 1 from public.projects p
                          where p.id = project_members.project_id and p.created_by = project_members.user_id));

-- 4. Check the result ---------------------------------------------------------
-- A grant made by another role, or a policy added by hand, survives the above.

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if has_column_privilege(r, 'public.project_members', 'invited_email', 'select')
       or has_column_privilege(r, 'public.project_members', 'invited_by', 'select')
       or has_any_column_privilege(r, 'public.project_members', 'insert')
       or has_column_privilege(r, 'public.project_members', 'invitationStatus', 'update')
       or has_column_privilege(r, 'public.project_members', 'user_id', 'update') then
      raise exception 'role % has more rights on public.project_members than intended; look for a grant made by another role', r;
    end if;
  end loop;
  if (select count(*) from pg_policies where schemaname = 'public' and tablename = 'project_members') <> 3 then
    raise exception 'unexpected policies on public.project_members';
  end if;
end
$$;
