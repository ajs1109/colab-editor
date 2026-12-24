-- Avatar storage and old usernames. Spec: docs/wave2-contract.md.
--
-- Safe to run on the existing database, and safe to run again.

-- 1. Avatars ------------------------------------------------------------------
-- The bucket is public: anyone can load a file by its URL, without any policy. The
-- policies below are for uploading, listing and deleting through the storage API.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 2097152, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Whether this is the path of an avatar of the caller: <user id>/<random>.<ext>.
-- The whole name is matched, so "..", extra folders and odd characters are out.
create or replace function public.is_own_avatar_path(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(p_name ~ ('^' || auth.uid()::text || '/[A-Za-z0-9_-]{8,64}\.(png|jpg|webp)$'), false)
$$;
revoke all on function public.is_own_avatar_path(text) from public, anon, authenticated;
grant execute on function public.is_own_avatar_path(text) to anon, authenticated;

-- Supabase owns storage.objects and has RLS on already; never alter the table here.
-- There is no update policy: every upload gets a new name, nothing is overwritten.
drop policy if exists "colab_avatars_select_own" on storage.objects;
create policy "colab_avatars_select_own" on storage.objects
  for select to authenticated
  using (bucket_id = 'avatars' and public.is_own_avatar_path(name));

drop policy if exists "colab_avatars_insert_own" on storage.objects;
create policy "colab_avatars_insert_own" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatars' and public.is_own_avatar_path(name));

drop policy if exists "colab_avatars_delete_own" on storage.objects;
create policy "colab_avatars_delete_own" on storage.objects
  for delete to authenticated
  using (bucket_id = 'avatars' and public.is_own_avatar_path(name));

-- Policies are combined with OR, so a loose one made for another bucket could open this
-- one. A restrictive policy is combined with AND; it lets every other bucket through.
drop policy if exists "colab_avatars_only_own" on storage.objects;
create policy "colab_avatars_only_own" on storage.objects
  as restrictive for all to anon, authenticated
  using (bucket_id is distinct from 'avatars' or public.is_own_avatar_path(name))
  with check (bucket_id is distinct from 'avatars' or public.is_own_avatar_path(name));

-- 2. Old usernames ------------------------------------------------------------
-- One row per name that was given up and that nobody has now. It points to the account,
-- not to the next name, so a -> b -> c needs no chain: both a and b lead to c.
-- user_id is null once the account is deleted; the row then only keeps the name reserved.

create table if not exists public.username_redirects (
  old_name   text primary key,
  user_id    uuid references public.users (id) on delete set null,
  created_at timestamptz not null default now()   -- when the name was given up
);
create index if not exists username_redirects_user_id_idx on public.username_redirects (user_id);

-- Not readable directly: someone's former names shouldn't be listable. The two functions
-- below only answer about a name the caller already knows.
alter table public.username_redirects enable row level security;
revoke all on public.username_redirects from public, anon, authenticated;

create or replace function public.track_username() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op <> 'DELETE' and new.name is not null then
    -- Checked after the row is written, not before. If the previous holder is giving the
    -- name up at this very moment, the unique index has made us wait for them, and this
    -- query sees the row they left.
    if exists (select 1 from public.username_redirects r
                where r.old_name = new.name
                  and r.user_id is distinct from new.id
                  and r.created_at > now() - interval '90 days') then
      raise exception 'username was given up recently and is on hold' using errcode = 'PT409';
    end if;
    delete from public.username_redirects r where r.old_name = new.name;
  end if;

  if tg_op <> 'INSERT' and old.name is not null then
    insert into public.username_redirects (old_name, user_id)
    values (old.name, case when tg_op = 'UPDATE' then new.id end)
    on conflict (old_name) do update
      set user_id = excluded.user_id, created_at = excluded.created_at;
  end if;

  if tg_op = 'DELETE' then
    -- Names of deleted accounts lead nowhere, so don't keep them longer than needed.
    delete from public.username_redirects r
     where r.user_id is null and r.created_at <= now() - interval '90 days';
  end if;
  return null; -- ignored for an "after" trigger
end
$$;
revoke all on function public.track_username() from public, anon, authenticated;

-- check_username (0002) runs before the write and keeps the rules about the name itself.
drop trigger if exists track_username_insert on public.users;
create trigger track_username_insert after insert on public.users
  for each row when (new.name is not null) execute function public.track_username();
drop trigger if exists track_username_update on public.users;
create trigger track_username_update after update on public.users
  for each row when (new.name is distinct from old.name) execute function public.track_username();
drop trigger if exists track_username_delete on public.users;
create trigger track_username_delete after delete on public.users
  for each row when (old.name is not null) execute function public.track_username();

-- The present name of whoever last gave this name up, or null.
create or replace function public.current_username(p_old_name text) returns text
language sql stable security definer set search_path = '' as $$
  select u.name
    from public.username_redirects r
    join public.users u on u.id = r.user_id
   where r.old_name = lower(p_old_name)
$$;

-- Whether the caller has to wait before taking this name, because someone else gave it up.
create or replace function public.username_on_hold(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.username_redirects r
                  where r.old_name = lower(p_name)
                    and r.user_id is distinct from auth.uid()
                    and r.created_at > now() - interval '90 days')
$$;

revoke all on function public.current_username(text), public.username_on_hold(text)
  from public, anon, authenticated;
grant execute on function public.current_username(text) to anon, authenticated;
grant execute on function public.username_on_hold(text) to authenticated;
