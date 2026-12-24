-- Rules that hold for the whole schema, read from the catalogs so that every
-- migration is covered, including later ones.
begin;

do $$
declare
  bad text;
begin
  select string_agg(c.relname, ', ') into bad
    from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relrowsecurity;
  if bad is not null then
    raise exception 'tables without row-level security: %', bad;
  end if;

  select string_agg(p.oid::regprocedure::text, ', ') into bad
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.prosecdef
     and not coalesce(p.proconfig @> array['search_path=""'], false);
  if bad is not null then
    raise exception 'security definer functions without "set search_path = ''''": %', bad;
  end if;

  -- Includes grants on single columns and grants to PUBLIC.
  select string_agg(format('%s on %s', r, t), ', ') into bad
    from unnest(array['anon', 'authenticated']) r,
         unnest(array['commits', 'file_tree', 'file_changes', 'blobs']) t
   where case when to_regclass('public.' || t) is not null then
           has_any_column_privilege(r, 'public.' || t, 'insert, update')
           or has_table_privilege(r, 'public.' || t, 'delete, truncate')
         end;
  if bad is not null then
    raise exception 'history can be written directly by: %', bad;
  end if;

  if has_column_privilege('anon', 'public.users', 'email', 'select')
     or has_column_privilege('authenticated', 'public.users', 'email', 'select') then
    raise exception 'users.email is readable';
  end if;
end
$$;

rollback;
