-- 0005: public.users rows are created for new accounts and backfilled for old ones.
begin;

create function pg_temp.expect_user(
  p_id uuid, p_email text, p_avatar text, p_provider text, p_label text
) returns void language plpgsql as $$
declare
  r public.users;
begin
  select * into r from public.users where id = p_id;
  if not found then
    raise exception '%: no public.users row', p_label;
  end if;
  if r.name is not null
     or r.email is distinct from p_email
     or r.avatar is distinct from p_avatar
     or r.provider is distinct from p_provider then
    raise exception '%: unexpected row %', p_label, r;
  end if;
end
$$;

-- Email and OAuth sign-ups ----------------------------------------------------
insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
  ('30000000-0000-0000-0000-000000000001', 'mail@x.io',
   '{"provider":"email","providers":["email"]}', '{"email_verified":false}'),
  ('30000000-0000-0000-0000-000000000002', 'hub@x.io',
   '{"provider":"github"}',
   '{"avatar_url":"https://avatars.githubusercontent.com/u/1?v=4","full_name":"Not A Username"}'),
  ('30000000-0000-0000-0000-000000000003', 'goo@x.io',
   '{"provider":"google"}', '{"picture":"https://lh3.googleusercontent.com/a/b=s96-c"}');

select pg_temp.expect_user('30000000-0000-0000-0000-000000000001', 'mail@x.io', null, 'email', 'email sign-up');
select pg_temp.expect_user('30000000-0000-0000-0000-000000000002', 'hub@x.io',
  'https://avatars.githubusercontent.com/u/1?v=4', 'github', 'GitHub sign-up');
select pg_temp.expect_user('30000000-0000-0000-0000-000000000003', 'goo@x.io',
  'https://lh3.googleusercontent.com/a/b=s96-c', 'google', 'Google sign-up');

-- Odd or missing metadata -----------------------------------------------------
-- The real columns are nullable.
alter table auth.users alter column raw_user_meta_data drop not null;
alter table auth.users alter column raw_app_meta_data drop not null;

insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
  ('30000000-0000-0000-0000-000000000011', null, null, null),
  ('30000000-0000-0000-0000-000000000012', 'b@x.io', '"text"', '[1,2]'),
  ('30000000-0000-0000-0000-000000000013', 'c@x.io', '{"provider":""}', '{"avatar_url":{"a":1}}'),
  ('30000000-0000-0000-0000-000000000014', 'd@x.io', '{}', '{"avatar_url":"javascript:alert(1)"}'),
  ('30000000-0000-0000-0000-000000000015', 'e@x.io', '{"provider":null}',
   jsonb_build_object('avatar_url', 'https://x.io/' || repeat('a', 5000))),
  ('30000000-0000-0000-0000-000000000016', 'f@x.io', '{}',
   '{"avatar_url":"","picture":"https://x.io/p.png"}');

select pg_temp.expect_user('30000000-0000-0000-0000-000000000011', null, null, 'email', 'null metadata');
select pg_temp.expect_user('30000000-0000-0000-0000-000000000012', 'b@x.io', null, 'email', 'non-object metadata');
select pg_temp.expect_user('30000000-0000-0000-0000-000000000013', 'c@x.io', null, 'email', 'object avatar');
select pg_temp.expect_user('30000000-0000-0000-0000-000000000014', 'd@x.io', null, 'email', 'script avatar');
select pg_temp.expect_user('30000000-0000-0000-0000-000000000015', 'e@x.io', null, 'email', 'oversized avatar');
select pg_temp.expect_user('30000000-0000-0000-0000-000000000016', 'f@x.io', 'https://x.io/p.png', 'email', 'empty avatar_url');

-- Works for the role Supabase Auth uses: insert on auth.users and nothing else ----
create role t08_auth_admin nologin;
grant usage on schema auth to t08_auth_admin;
grant insert on auth.users to t08_auth_admin;
set local role t08_auth_admin;
insert into auth.users (id, email) values ('30000000-0000-0000-0000-000000000021', 'g@x.io');
reset role;
select pg_temp.expect_user('30000000-0000-0000-0000-000000000021', 'g@x.io', null, 'email', 'auth admin role');

-- Another trigger already created the row: keep it, and don't fail --------------
create function pg_temp.legacy_trigger() returns trigger language plpgsql as $$
begin
  insert into public.users (id, email, name, avatar) values (new.id, new.email, 'legacy-1', 'https://old/a.png');
  return new;
end
$$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function pg_temp.legacy_trigger();
insert into auth.users (id, email, raw_user_meta_data) values
  ('30000000-0000-0000-0000-000000000031', 'h@x.io', '{"avatar_url":"https://new/a.png"}');
do $$
begin
  if not exists (
    select 1 from public.users
     where id = '30000000-0000-0000-0000-000000000031' and name = 'legacy-1' and avatar = 'https://old/a.png'
  ) then
    raise exception 'existing row was changed';
  end if;
end
$$;
drop trigger on_auth_user_created on auth.users;

-- An error while creating the row must not fail the sign-up ----------------------
alter table public.users add constraint t08_boom check (email <> 'boom@x.io');
set local client_min_messages = error; -- hide the expected warning
insert into auth.users (id, email) values ('30000000-0000-0000-0000-000000000041', 'boom@x.io');
reset client_min_messages;
alter table public.users drop constraint t08_boom;
do $$
begin
  if not exists (select 1 from auth.users where id = '30000000-0000-0000-0000-000000000041') then
    raise exception 'the sign-up was lost';
  end if;
  if exists (select 1 from public.users where id = '30000000-0000-0000-0000-000000000041') then
    raise exception 'expected no public.users row after a failed insert';
  end if;
end
$$;

-- Backfill: run the migration file again over accounts without a row --------------
alter table auth.users disable trigger zz_create_public_user;
insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data, created_at) values
  ('30000000-0000-0000-0000-000000000051', 'old@x.io', '{"provider":"github"}',
   '{"avatar_url":"https://x.io/old.png"}', '2024-01-02 03:04:05+00'),
  ('30000000-0000-0000-0000-000000000052', null, null, null, '2024-01-02 03:04:05+00');
alter table auth.users enable trigger zz_create_public_user;
create temp table before_backfill as select * from public.users;

\ir ../migrations/0005_auth_user_trigger.sql

select pg_temp.expect_user('30000000-0000-0000-0000-000000000051', 'old@x.io', 'https://x.io/old.png', 'github', 'backfill');
select pg_temp.expect_user('30000000-0000-0000-0000-000000000052', null, null, 'email', 'backfill without metadata');
select pg_temp.expect_user('30000000-0000-0000-0000-000000000041', 'boom@x.io', null, 'email', 'backfill after a failed insert');
do $$
begin
  if (select created_at from public.users where id = '30000000-0000-0000-0000-000000000051')
     <> '2024-01-02 03:04:05+00' then
    raise exception 'backfill should keep the sign-up date';
  end if;
  if exists (select * from before_backfill except select * from public.users) then
    raise exception 'the backfill changed existing rows';
  end if;
  if exists (select 1 from auth.users a left join public.users p on p.id = a.id where p.id is null) then
    raise exception 'an account still has no row';
  end if;
  if (select count(*) from pg_trigger
       where tgrelid = 'auth.users'::regclass and tgfoid = 'public.create_user_for_auth_user()'::regprocedure) <> 1 then
    raise exception 'expected exactly one trigger after re-running';
  end if;
end
$$;

-- Clients can't call it ------------------------------------------------------------
do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if has_function_privilege(r, 'public.create_user_for_auth_user()', 'execute') then
      raise exception '% may execute create_user_for_auth_user()', r;
    end if;
  end loop;
end
$$;

rollback;
