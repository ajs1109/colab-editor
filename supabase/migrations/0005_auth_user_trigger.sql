-- Creates the public.users row for every account, from a trigger on auth.users.
--
-- Replaces the client-side insert (users.captureUserDetails), which 0002 forbids.
-- `name` stays null until the user picks a username at /profile/setup.
--
-- Safe to re-run and on the live database: existing rows are never changed.

create or replace function public.create_user_for_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- Editable by the user at sign-up, so only accept something that looks like a web address.
  -- GitHub sends avatar_url; Google sends avatar_url and/or picture.
  v_avatar text := coalesce(
    nullif(new.raw_user_meta_data ->> 'avatar_url', ''),
    new.raw_user_meta_data ->> 'picture'
  );
begin
  insert into public.users (id, email, avatar, provider)
  values (
    new.id,
    new.email,
    case when v_avatar ~* '^https?://\S+$' and length(v_avatar) <= 2048 then v_avatar end,
    coalesce(nullif(new.raw_app_meta_data ->> 'provider', ''), 'email')
  )
  on conflict (id) do nothing;
  return null; -- ignored for an "after" trigger
exception when others then
  -- An error here would abort the sign-up. Re-running this migration adds the missing row.
  raise warning 'could not create public.users row for %: % (%)', new.id, sqlerrm, sqlstate;
  return null;
end
$$;

comment on function public.create_user_for_auth_user() is
  'Trigger on auth.users: creates the matching public.users row. Never fails the sign-up.';

revoke all on function public.create_user_for_auth_user() from public, anon, authenticated;

-- "create or replace", because dropping a trigger needs ownership of auth.users, which
-- the postgres role doesn't have on Supabase.
--
-- Triggers fire in name order. The zz_ prefix puts this one after any trigger made by hand
-- in the dashboard: if that one already added the row, this one does nothing. The other
-- way round, its insert would hit a duplicate key and the sign-up would fail.
create or replace trigger zz_create_public_user
  after insert on auth.users
  for each row execute function public.create_user_for_auth_user();

do $$
declare
  t record;
begin
  for t in
    select tg.tgname, tg.tgfoid::regprocedure as func
      from pg_catalog.pg_trigger tg
     where tg.tgrelid = 'auth.users'::regclass
       and not tg.tgisinternal
       and tg.tgname <> 'zz_create_public_user'
       and (tg.tgtype & 4) <> 0 -- fires on insert
  loop
    raise warning 'auth.users already has an insert trigger % calling %. Check that it does not set public.users.name (0002 would reject it and sign-ups would fail), and drop it if this migration replaces it.',
      t.tgname, t.func;
  end loop;
end
$$;

-- Accounts that never got a row. Same mapping as the function above.
insert into public.users (id, created_at, email, avatar, provider)
select
  u.id,
  coalesce(u.created_at, now()),
  u.email,
  case when a.avatar ~* '^https?://\S+$' and length(a.avatar) <= 2048 then a.avatar end,
  coalesce(nullif(u.raw_app_meta_data ->> 'provider', ''), 'email')
from auth.users u
cross join lateral (
  select coalesce(
    nullif(u.raw_user_meta_data ->> 'avatar_url', ''),
    u.raw_user_meta_data ->> 'picture'
  ) as avatar
) a
where not exists (select 1 from public.users p where p.id = u.id)
on conflict do nothing;
