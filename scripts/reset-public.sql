-- !! DELETES EVERYTHING IN SCHEMA "public". Only for going back to a backup. !!
--
-- Empties the database of this app before a backup is loaded: docs/LAUNCH.md, "The way back".
-- Accounts (schema auth) and uploaded files stay. Always run it together with the restore, in one
-- transaction (psql --single-transaction), so that nothing is lost if the restore fails.

drop schema public cascade;
create schema public;

-- As in a new Supabase project.
grant usage on schema public to postgres, anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to postgres, anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to postgres, anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to postgres, anon, authenticated, service_role;
