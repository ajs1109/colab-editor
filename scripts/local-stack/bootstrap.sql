-- What a Supabase project contains before our migrations run. Executed by the superuser
-- (supabase_admin) on a new cluster; GoTrue then creates its own tables in schema auth.
--
-- The important difference from supabase/tests/auth_stub.sql: here, as on Supabase, the
-- migrations run as `postgres`, which is NOT a superuser and doesn't own the schemas auth,
-- storage and realtime.

-- Roles ---------------------------------------------------------------------------

create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;
create role authenticator login noinherit;
grant anon, authenticated, service_role to authenticator;
create role supabase_auth_admin login noinherit createrole;
create role supabase_storage_admin nologin noinherit;
create role supabase_realtime_admin nologin noinherit;
create role dashboard_user nologin createdb createrole replication; -- GoTrue grants to it

create role postgres login createdb createrole bypassrls replication;
grant anon, authenticated, service_role, authenticator to postgres with admin option;
grant pg_monitor, pg_read_all_data, pg_signal_backend to postgres;

alter role anon set statement_timeout = '3s';
alter role authenticated set statement_timeout = '8s';
alter role authenticator set statement_timeout = '8s';
alter role supabase_auth_admin set search_path = 'auth';

alter database postgres owner to postgres;
alter database postgres set search_path = "$user", public, extensions;
set search_path = "$user", public, extensions;

grant usage on schema public to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;

create schema extensions;
grant usage on schema extensions to anon, authenticated, service_role;
grant all on schema extensions to postgres;
create extension pgcrypto with schema extensions;

-- auth ----------------------------------------------------------------------------
-- Tables and functions, including auth.uid(), come from GoTrue's own migrations.

create schema auth authorization supabase_auth_admin;
grant usage on schema auth to anon, authenticated, service_role, postgres;
alter default privileges for role supabase_auth_admin in schema auth grant all on tables to postgres, dashboard_user;
alter default privileges for role supabase_auth_admin in schema auth grant all on sequences to postgres, dashboard_user;
alter default privileges for role supabase_auth_admin in schema auth grant all on routines to postgres, dashboard_user;

-- storage -------------------------------------------------------------------------

create schema storage authorization supabase_storage_admin;
grant usage on schema storage to anon, authenticated, service_role, postgres;

create table storage.buckets (
  id                 text primary key,
  name               text not null unique,
  owner              uuid,
  created_at         timestamptz default now(),
  updated_at         timestamptz default now(),
  public             boolean default false,
  avif_autodetection boolean default false,
  file_size_limit    bigint,
  allowed_mime_types text[],
  owner_id           text
);
create table storage.objects (
  id               uuid primary key default gen_random_uuid(),
  bucket_id        text references storage.buckets (id),
  name             text,
  owner            uuid,
  created_at       timestamptz default now(),
  updated_at       timestamptz default now(),
  last_accessed_at timestamptz default now(),
  metadata         jsonb,
  path_tokens      text[] generated always as (string_to_array(name, '/')) stored,
  version          text,
  owner_id         text,
  user_metadata    jsonb
);
create unique index bucketid_objname on storage.objects (bucket_id, name);
alter table storage.buckets enable row level security;
alter table storage.objects enable row level security;
alter table storage.buckets owner to supabase_storage_admin;
alter table storage.objects owner to supabase_storage_admin;
grant all on storage.buckets, storage.objects to anon, authenticated, service_role, postgres;

create function storage.foldername(name text) returns text[] language sql immutable as $$
  select (string_to_array(name, '/'))[1 : array_length(string_to_array(name, '/'), 1) - 1]
$$;
create function storage.filename(name text) returns text language sql immutable as $$
  select (string_to_array(name, '/'))[array_length(string_to_array(name, '/'), 1)]
$$;
create function storage.extension(name text) returns text language sql immutable as $$
  select reverse(split_part(reverse(storage.filename(name)), '.', 1))
$$;

-- Supabase refuses to delete rows with SQL, because that would leave the file behind.
create function storage.protect_delete() returns trigger language plpgsql as $$
begin
  if coalesce(current_setting('storage.allow_delete_query', true), 'false') <> 'true' then
    raise exception 'Direct deletion from storage tables is not allowed. Use the Storage API instead.'
      using errcode = '42501';
  end if;
  return null;
end
$$;
create trigger protect_objects_delete before delete on storage.objects
  for each statement execute function storage.protect_delete();
create trigger protect_buckets_delete before delete on storage.buckets
  for each statement execute function storage.protect_delete();

-- realtime ------------------------------------------------------------------------

create schema realtime authorization supabase_realtime_admin;
grant usage on schema realtime to anon, authenticated, service_role, postgres;

create table realtime.messages (
  topic          text not null,
  extension      text not null,
  payload        jsonb,
  event          text,
  private        boolean default false,
  updated_at     timestamp not null default now(),
  inserted_at    timestamp not null default now(),
  id             uuid not null default gen_random_uuid(),
  binary_payload bytea,
  primary key (id, inserted_at)
) partition by range (inserted_at);
create table realtime.messages_default partition of realtime.messages default; -- daily ones on Supabase
alter table realtime.messages enable row level security;
alter table realtime.messages owner to supabase_realtime_admin;
alter table realtime.messages_default owner to supabase_realtime_admin;
grant select, insert, update on realtime.messages to anon, authenticated, service_role, postgres;

create function realtime.topic() returns text language sql stable as $$
  select nullif(current_setting('realtime.topic', true), '')::text
$$;

-- As on Supabase: not security definer, a failure is only a warning, and an "id" is added.
create function realtime.send(payload jsonb, event text, topic text, private boolean default true)
returns void language plpgsql as $$
declare
  generated_id  uuid := gen_random_uuid();
  final_payload jsonb;
begin
  begin
    if payload ? 'id' then
      final_payload := payload;
    else
      final_payload := jsonb_set(payload, '{id}', to_jsonb(generated_id));
    end if;
    execute format('set local realtime.topic to %L', topic);
    insert into realtime.messages (id, payload, event, topic, private, extension)
    values (generated_id, final_payload, event, topic, private, 'broadcast');
  exception when others then
    raise warning 'ErrorSendingBroadcastMessage: %', sqlerrm;
  end;
end
$$;

-- Supabase reads new rows from the replication log. Here a trigger tells the gateway, and
-- NOTIFY has the same property: nothing is sent unless the transaction commits.
create function realtime.local_stack_notify() returns trigger language plpgsql as $$
begin
  perform pg_notify('local_stack_realtime', new.id::text);
  return null;
end
$$;
create trigger local_stack_notify after insert on realtime.messages
  for each row when (new.extension = 'broadcast') execute function realtime.local_stack_notify();

-- What `postgres` may do in the schemas it doesn't own --------------------------------
-- Supabase lets it manage policies there through an extension. Here it inherits the owners'
-- rights instead, and this trigger takes everything but policies away again.

grant supabase_storage_admin, supabase_realtime_admin to postgres with inherit true, set false;

create function extensions.local_stack_guard() returns event_trigger
language plpgsql security definer set search_path = '' as $$
declare
  r record;
begin
  if session_user <> 'postgres' then return; end if;
  if tg_event = 'sql_drop' then
    for r in select object_identity, object_type from pg_event_trigger_dropped_objects()
              where original and schema_name in ('auth', 'storage', 'realtime') and object_type not in ('policy', 'trigger')
    loop
      raise exception 'must be owner of % % (local stack: Supabase would refuse this)', r.object_type, r.object_identity
        using errcode = '42501';
    end loop;
  else
    for r in select object_identity, object_type, command_tag from pg_event_trigger_ddl_commands()
              where schema_name in ('auth', 'storage', 'realtime')
                and command_tag not in ('CREATE POLICY', 'ALTER POLICY', 'CREATE TRIGGER', 'COMMENT', 'GRANT', 'REVOKE')
    loop
      raise exception 'must be owner of % % (local stack: Supabase would refuse this %)',
        r.object_type, r.object_identity, r.command_tag using errcode = '42501';
    end loop;
  end if;
end
$$;
revoke all on function extensions.local_stack_guard() from public;
create event trigger local_stack_guard_ddl on ddl_command_end execute function extensions.local_stack_guard();
create event trigger local_stack_guard_drop on sql_drop execute function extensions.local_stack_guard();
