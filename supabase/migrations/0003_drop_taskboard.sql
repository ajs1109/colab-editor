-- !! OPTIONAL, AND IT DESTROYS DATA. BACK UP FIRST. !!
--
-- Permanently deletes the tables of the removed task board, with every task,
-- comment, label and activity in them. There is no undo.
--
-- Skip this file if you want to keep that data: nothing else depends on it, and 0002
-- already closed these tables to API users. To back them up first:
--   pg_dump "$DATABASE_URL" -t public.tasks -t public.statuses -t public.sizes \
--     -t public.priorities -t public.labels -t public.activities -t public.comments \
--     -t public.task_assignees -t public.task_labels > taskboard-backup.sql
--
-- The list comes from the old dashboard dump. There is deliberately no "cascade": if
-- something unexpected still refers to one of these tables, the migration fails and
-- drops nothing.

drop table if exists public.task_labels;
drop table if exists public.task_assignees;
drop table if exists public.activities;
drop table if exists public.comments;
drop table if exists public.tasks;
drop table if exists public.statuses;
drop table if exists public.sizes;
drop table if exists public.priorities;
drop table if exists public.labels;
