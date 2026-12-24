-- Smaller storage limits, for a Supabase project on the Free plan (500 MB of database and 1 GB
-- of files for all users together). Run it once, after migration 0009, in the SQL editor.
--
-- The limits that 0009 sets fit the Pro plan: a single account could fill a Free database, and
-- Supabase then makes it read-only for everyone. Even with these, about five accounts that
-- each use their full 100 MB are enough, so watch the size (docs/LAUNCH.md, part E).
--
-- After moving to Pro, run the update at the end of this file instead.

update public.limits l
   set max = v.max
  from (values
    ('project_bytes',        50 * 1048576),
    ('owner_bytes',         100 * 1048576),
    ('project_draft_bytes',  16 * 1048576),
    ('owner_draft_bytes',    32 * 1048576),
    ('projects_owned',      100),
    ('commit_files_day',  20000),
    ('avatar_files',          5)
  ) v (name, max)
 where l.name = v.name
returning l.name, l.max, l.note;

-- Back to the limits of migration 0009:
--
-- update public.limits l set max = v.max
--   from (values ('project_bytes', 524288000), ('owner_bytes', 2147483648), ('project_draft_bytes', 268435456),
--                ('owner_draft_bytes', 1073741824), ('projects_owned', 500), ('commit_files_day', 100000),
--                ('avatar_files', 20)) v (name, max)
--  where l.name = v.name;
