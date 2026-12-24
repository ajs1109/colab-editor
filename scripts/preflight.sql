-- Looks for things in the database that would stop the migrations, break the new version of
-- the site, or leave a hole in its protection. How to use it: docs/LAUNCH.md, part B2.
--
-- It only reads. The whole script is one SELECT, so it can be pasted into the Supabase SQL
-- editor, which shows its result as a table. From a terminal:
--   PGOPTIONS='-c default_transaction_read_only=on' psql "$DATABASE_URL" -X -f scripts/preflight.sql
--
-- Safe to run at any time: before the migrations, between them, and afterwards.
--
--   STOP   fix it before running the migrations
--   CHECK  look at it and decide; the migrations run either way
--   INFO   good to know, nothing to do
--
-- Rows are shown by id, never with email addresses or file contents. A check on the data lists
-- at most 50 rows; run the script again after fixing them.
--
-- How it works: tables and columns may be missing, and a normal query would fail on those. So
-- each check is a text, run by query_to_xml only if everything in its "needs" list exists.

with
known as (
  select
    array['users', 'projects', 'project_members', 'commits', 'file_tree', 'file_changes'] as core_tables,
    array['activities', 'comments', 'labels', 'priorities', 'sizes', 'statuses', 'tasks', 'task_assignees', 'task_labels'] as board_tables
),

-- What each migration leaves behind, so that we can tell whether it ran.
migrations (version, is_applied) as (
  values
    ('0000', to_regclass('public.users') is not null and to_regclass('public.projects') is not null
             and to_regclass('public.project_members') is not null),
    ('0001', exists (select 1 from pg_attribute where attrelid = to_regclass('public.file_tree') and attname = 'is_deleted')),
    ('0002', to_regproc('public.can_admin_project') is not null and to_regclass('public.reserved_names') is not null),
    ('0004', to_regproc('public.files_at_commit') is not null and to_regclass('public.blobs') is not null),
    ('0005', exists (select 1 from pg_trigger where tgrelid = to_regclass('auth.users') and tgname = 'zz_create_public_user')),
    ('0006', to_regproc('public.is_own_avatar_path') is not null and to_regclass('public.username_redirects') is not null),
    ('0007', to_regproc('public.collab_open') is not null and to_regclass('public.collab_docs') is not null),
    ('0008', to_regproc('public.project_invitations') is not null
             and exists (select 1 from pg_attribute where attrelid = to_regclass('public.project_members') and attname = 'invited_email')),
    ('0009', to_regproc('public.limit_max') is not null and to_regclass('public.limits') is not null)
),

-- What the Supabase CLI has written down as applied, if it was ever used.
history (version) as (
  select t.version
    from (select case when to_regclass('supabase_migrations.schema_migrations') is not null
                      then query_to_xml('select version from supabase_migrations.schema_migrations', false, false, '') end as x) q
   cross join lateral xmltable('/table/row' passing q.x columns version text path 'version') t
),

-- Tables and functions that the migrations create, by migration.
own_objects (version, tables, functions) as (
  values
    ('0002', array['reserved_names'],
             array['check_username', 'check_project_name', 'check_member_consent', 'project_role', 'can_read_project',
                   'can_write_project', 'can_admin_project', 'respond_to_invite']),
    ('0004', array['blobs'], array['create_project', 'create_commit', 'files_at_commit', 'file_at_commit']),
    ('0005', array[]::text[], array['create_user_for_auth_user']),
    ('0006', array['username_redirects'], array['is_own_avatar_path', 'track_username', 'current_username', 'username_on_hold']),
    ('0007', array['collab_docs', 'collab_updates', 'collab_editors'],
             array['collab_check_write', 'collab_decode', 'collab_state', 'collab_lock', 'collab_open', 'collab_push',
                   'collab_compact', 'collab_reset', 'collab_drafts', 'channel_project', 'can_read_channel', 'can_send_to_channel']),
    ('0008', array[]::text[], array['my_verified_email', 'invite_member', 'project_invitations', 'my_invitations']),
    ('0009', array['limits', 'rate_counters', 'project_storage'],
             array['limit_max', 'check_rate', 'clean_rate_counters', 'mailbox_key', 'limit_projects', 'limit_commits',
                   'count_blob', 'history_bytes', 'limit_storage', 'limit_username_changes', 'can_add_avatar', 'track_draft',
                   'limit_drafts', 'collab_spend', 'limit_text'])
),

-- Columns that the migrations and the app rely on but only create in an empty database.
-- keep_optional: they store null there. The exact type matters: a varchar(50) refuses
-- longer names, which the app allows, and functions that promise text can fail on it when called.
own_columns (tab, col, typ, keep_optional) as (
  values
    ('users', 'id', 'uuid', false), ('users', 'created_at', 'timestamp with time zone', false),
    ('users', 'email', 'text', true), ('users', 'name', 'text', true), ('users', 'description', 'text', true),
    ('users', 'avatar', 'character varying', true), ('users', 'updated_at', 'timestamp with time zone', true),
    ('users', 'links', 'jsonb[]', true), ('users', 'provider', 'text', true),
    ('projects', 'id', 'uuid', false), ('projects', 'created_at', 'timestamp with time zone', false),
    ('projects', 'updated_at', 'timestamp with time zone', true), ('projects', 'name', 'text', false),
    ('projects', 'description', 'text', true), ('projects', 'readme', 'text', true),
    ('projects', 'created_by', 'uuid', false), ('projects', 'closed', 'boolean', true),
    ('project_members', 'id', 'uuid', false), ('project_members', 'project_id', 'uuid', false),
    ('project_members', 'user_id', 'uuid', true), ('project_members', 'role', 'text', false),
    ('project_members', 'invitationStatus', 'text', false), ('project_members', 'created_at', 'timestamp with time zone', false),
    ('project_members', 'invited_at', 'timestamp with time zone', true),
    ('project_members', 'joined_at', 'timestamp with time zone', true),
    ('project_members', 'updated_at', 'timestamp with time zone', true),
    ('commits', 'id', 'uuid', false), ('commits', 'project_id', 'uuid', false), ('commits', 'message', 'text', false),
    ('commits', 'committer_id', 'uuid', false), ('commits', 'parent_commit_id', 'uuid', true),
    ('commits', 'committed_at', 'timestamp with time zone', false), ('commits', 'created_at', 'timestamp with time zone', false),
    ('file_tree', 'id', 'uuid', false), ('file_tree', 'project_id', 'uuid', false), ('file_tree', 'commit_id', 'uuid', false),
    ('file_tree', 'path', 'text', false), ('file_tree', 'name', 'text', false), ('file_tree', 'type', 'text', false),
    ('file_tree', 'content', 'text', true), ('file_tree', 'size', 'integer', true),
    ('file_tree', 'extension', 'text', true), ('file_tree', 'mime_type', 'text', true),
    ('file_changes', 'id', 'uuid', false), ('file_changes', 'commit_id', 'uuid', false),
    ('file_changes', 'file_id', 'uuid', false), ('file_changes', 'change_type', 'text', false),
    ('file_changes', 'old_path', 'text', true), ('file_changes', 'new_path', 'text', true),
    ('file_changes', 'old_content', 'text', true), ('file_changes', 'new_content', 'text', true),
    ('file_changes', 'additions', 'integer', false), ('file_changes', 'deletions', 'integer', false),
    ('file_changes', 'created_at', 'timestamp with time zone', false)
),
live_columns as (
  select c.relname as tab, a.attname as col, format_type(a.atttypid, a.atttypmod) as typ,
         a.attnotnull as is_required, a.atthasdef or a.attidentity <> '' as has_default
    from pg_class c
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
),

-- Checks on the structure ----------------------------------------------------------------
structure (ord, level, topic, found, advice) as (

  select 1, 'STOP', 'Wrong role', 'connected as ' || current_user,
         'The migrations have to run as "postgres". Use the SQL editor, or the connection string from the dashboard.'
   where current_user <> 'postgres'

  union all
  select 2, 'STOP', 'PostgreSQL is too old', 'version ' || current_setting('server_version'),
         'Version 15 or newer is needed. Upgrade under Settings > Infrastructure, after a backup.'
   where current_setting('server_version_num')::integer < 150000

  union all
  select 3, 'INFO', 'Migrations that have run', coalesce(string_agg(m.version, ', ' order by m.version), 'none'),
         'Judged by what is in the database. 0003 can''t be told apart; it only deletes the old task board.'
    from migrations m where m.is_applied

  union all
  select 3, 'INFO', 'Migrations that the Supabase CLI has recorded', string_agg(h.version, ', ' order by h.version),
         'Only this list decides what "supabase db push" applies.'
    from history h having count(*) > 0

  union all
  select 3, 'STOP', 'Migration recorded but not applied', m.version,
         format('supabase db push would skip it: supabase migration repair --status reverted %s', m.version)
    from migrations m join history h using (version) where not m.is_applied

  -- 0000 and 0001 can simply run again.
  union all
  select 3, 'CHECK', 'Migration applied but not recorded', m.version,
         format('supabase db push runs it again. That is harmless if it also runs all later ones again. To skip it: supabase migration repair --status applied %s', m.version)
    from migrations m where m.is_applied and m.version >= '0002' and not exists (select 1 from history h where h.version = m.version)

  union all
  select 4, 'STOP', 'Part of Supabase is missing', x.name, 'Restart the project in the dashboard; if it stays missing, ask Supabase support.'
    from (values ('realtime.messages', to_regclass('realtime.messages')::text), ('realtime.topic()', to_regproc('realtime.topic')::text),
                 ('realtime.send()', to_regproc('realtime.send')::text), ('storage.objects', to_regclass('storage.objects')::text),
                 ('storage.buckets', to_regclass('storage.buckets')::text), ('auth.uid()', to_regproc('auth.uid')::text)) x (name, exists_as)
   where x.exists_as is null

  union all
  select 5, 'STOP', 'Column has another type than expected', format('public.%I.%I is %s, expected %s', o.tab, o.col, l.typ, o.typ),
         format('alter table public.%I alter column %I type %s;', o.tab, o.col, o.typ)
    from own_columns o join live_columns l using (tab, col)
   where l.typ <> o.typ

  union all
  select 6, 'STOP', 'Column is missing', format('public.%I.%I (%s)', o.tab, o.col, o.typ),
         format('alter table public.%I add column %I %s;', o.tab, o.col, o.typ)
    from own_columns o
   where exists (select 1 from live_columns l where l.tab = o.tab)
     and not exists (select 1 from live_columns l where l.tab = o.tab and l.col = o.col)

  union all
  select 7, 'STOP', 'Column must allow empty values', format('public.%I.%I', o.tab, o.col),
         format('alter table public.%I alter column %I drop not null;', o.tab, o.col)
    from own_columns o join live_columns l using (tab, col)
   where o.keep_optional and l.is_required

  union all
  select 8, 'STOP', 'Column the new version never fills in', format('public.%I.%I is required and has no default', l.tab, l.col),
         format('alter table public.%I alter column %I drop not null;', l.tab, l.col)
    from live_columns l cross join known k
   where l.tab = any (k.core_tables) and l.is_required and not l.has_default
     and not exists (select 1 from own_columns o where o.tab = l.tab and o.col = l.col)
     and l.col not in ('seq', 'commit_seq', 'is_deleted') -- from 0001 and 0002

  union all
  select 9, 'STOP', 'Table belongs to another role', format('public.%I belongs to %s', c.relname, pg_get_userbyid(c.relowner)),
         'The migrations can''t change it. Ask Supabase support to make "postgres" its owner.'
    from pg_class c cross join known k
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
     and c.relname = any (k.core_tables || k.board_tables) and pg_get_userbyid(c.relowner) <> 'postgres'

  union all
  select 10, 'STOP', 'Rights granted by another role',
         format('public.%I: %s to %s, granted by %s', g.relname, string_agg(distinct g.privilege_type, ', '),
                g.grantee, g.grantor),
         'The migrations can''t take these away. Ask Supabase support to revoke them.'
    from (select c.relname, x.privilege_type, pg_get_userbyid(x.grantor) as grantor,
                 case x.grantee when 0 then 'everyone' else pg_get_userbyid(x.grantee) end as grantee
            from pg_class c
            left join pg_attribute a on a.attrelid = c.oid and a.attacl is not null
           cross join known k
           cross join lateral (select * from aclexplode(c.relacl) union all select * from aclexplode(a.attacl)) x
           where c.relnamespace = 'public'::regnamespace and c.relname = any (k.core_tables)) g
   where g.grantee in ('everyone', 'anon', 'authenticated') and g.grantor <> 'postgres'
   group by g.relname, g.grantee, g.grantor

  union all
  select 11, 'STOP', 'Name is already taken', format('table public.%I exists, but migration %s has not run', t, o.version),
         format('Find out what it is for. If nothing needs it: alter table public.%I rename to %I;', t, 'old_' || t)
    from own_objects o join migrations m on m.version = o.version and not m.is_applied
   cross join unnest(o.tables) t
   where to_regclass(format('public.%I', t)) is not null

  union all
  select 12, 'STOP', 'Name is already taken', format('function %s exists, but migration %s has not run', p.oid::regprocedure, o.version),
         format('Find out what it is for. If nothing needs it: drop function %s;', p.oid::regprocedure)
    from own_objects o join migrations m on m.version = o.version and not m.is_applied
    join pg_proc p on p.pronamespace = 'public'::regnamespace and p.proname = any (o.functions)
   -- 0008 replaces this one of 0002, and 0007 and 0009 replace some of each other's
   where not exists (select 1 from own_objects e join migrations n on n.version = e.version and n.is_applied
                      where p.proname = any (e.functions))

  union all
  select 13, case when p.pronamespace = 'public'::regnamespace then 'STOP' else 'CHECK' end, 'Sign-up trigger that can get in the way',
         format('%s (calls %s)', pg_get_triggerdef(t.oid), t.tgfoid::regprocedure),
         case when p.pronamespace = 'public'::regnamespace
              then format('0005 replaces it. If it sets a username, every sign-up fails after the migrations. Keep a copy of the text on the left, then: drop function %s cascade;', t.tgfoid::regprocedure)
              else 'Make sure that it does not write to public.users. 0005 creates that row.' end
    from pg_trigger t join pg_proc p on p.oid = t.tgfoid
   where t.tgrelid = to_regclass('auth.users') and not t.tgisinternal and t.tgname <> 'zz_create_public_user'

  union all
  select 14, 'CHECK', 'Trigger made by hand', format('%s (calls %s)', pg_get_triggerdef(t.oid), t.tgfoid::regprocedure),
         format('One that only sets updated_at is fine. One that adds members or commits, or changes names, collides with the new version: drop trigger %I on %s;', t.tgname, t.tgrelid::regclass)
    from pg_trigger t join pg_class c on c.oid = t.tgrelid cross join known k
   where c.relnamespace = 'public'::regnamespace and c.relname = any (k.core_tables) and not t.tgisinternal
     and not exists (select 1 from own_objects o join pg_proc p on p.oid = t.tgfoid where p.proname = any (o.functions))

  union all
  select 15, 'CHECK', 'Rule made by hand', format('%s on public.%I: %s', con.conname, c.relname, pg_get_constraintdef(con.oid)),
         format('Must allow what the new version writes. If in doubt: alter table public.%I drop constraint %I;', c.relname, con.conname)
    from pg_constraint con join pg_class c on c.oid = con.conrelid cross join known k
   where c.relnamespace = 'public'::regnamespace and c.relname = any (k.core_tables)
     and (con.contype in ('c', 'x')
          or con.contype = 'u' and con.conname not in ('project_members_id_key', 'file_tree_path_commit_id_key'))
     and con.conname not in ('project_members_role_check', 'project_members_user_or_email_check')
     and not (con.contype = 'c' and c.relname = 'file_changes'
              and pg_get_constraintdef(con.oid) like all (array['%change_type%', '%''added''%', '%''modified''%', '%''deleted''%', '%''renamed''%']))
     and not (con.contype = 'c' and c.relname = 'file_tree'
              and pg_get_constraintdef(con.oid) like all (array['%type%', '%''file''%', '%''dir''%']))
     and not (con.contype = 'c' and c.relname = 'project_members'
              and (select array_agg(a.attname::text) from pg_attribute a where a.attrelid = c.oid and a.attnum = any (con.conkey))
                  in (array['role'], array['invitationStatus'])) -- 0002 removes these

  -- Between the core tables, except that deleting a commit's parent is never done on its own.
  union all
  select 15, 'CHECK', 'Prevents deleting an account or a project',
         format('%s on public.%I: %s%s', con.conname, c.relname, pg_get_constraintdef(con.oid),
                case when a.attname = 'committer_id' and a.attnotnull then ', and the column is required' else '' end),
         case when a.attname = 'committer_id'
              then format('An account with commits can''t be deleted. To allow it, keeping the commits: alter table public.commits alter column committer_id drop not null, drop constraint %1$I, add constraint %1$I foreign key (committer_id) references public.users (id) on delete set null;', con.conname)
              else format('Deleting fails while there are such rows. To delete them along: alter table public.%1$I drop constraint %2$I, add constraint %2$I foreign key (%3$I) references %4$s (id) on delete cascade;',
                          c.relname, con.conname, a.attname, con.confrelid::regclass) end
    from pg_constraint con
    join pg_class c on c.oid = con.conrelid
    join pg_attribute a on a.attrelid = c.oid and a.attnum = con.conkey[1]
   cross join known k
   where con.contype = 'f' and c.relnamespace = 'public'::regnamespace and c.relname = any (k.core_tables)
     and con.confrelid in (to_regclass('auth.users'), to_regclass('public.users'), to_regclass('public.projects'))
     and (con.confdeltype in ('a', 'r') or a.attname = 'committer_id' and a.attnotnull)

  union all
  select 16, 'CHECK', 'View that visitors can read', format('public.%I', c.relname),
         format('A view shows what its creator may see, whatever the new rules say. The app uses none. If nothing else needs it: revoke all on public.%I from anon, authenticated;', c.relname)
    from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('v', 'm', 'f')
     and not coalesce(c.reloptions::text ~* 'security_invoker=(true|on|1)', false)
     and (has_any_column_privilege('anon', c.oid, 'select') or has_any_column_privilege('authenticated', c.oid, 'select'))
     and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')

  union all
  select 17, 'CHECK', 'Function that visitors can run with full rights', p.oid::regprocedure::text,
         format('It ignores the new rules ("security definer"). The app does not call it. If nothing else needs it: revoke all on function %s from public, anon, authenticated;', p.oid::regprocedure)
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.prosecdef and p.prokind in ('f', 'p')
     and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))
     and p.proname not in ('create_commit_with_changes', 'get_project_files_at_commit') -- 0002 closes these
     and not exists (select 1 from own_objects o where p.proname = any (o.functions))
     and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')

  union all
  select 18, 'CHECK', 'Storage policy made by hand', format('"%s" (%s, for %s)', p.policyname, lower(p.cmd), array_to_string(p.roles, ', ')),
         format('The new version only uses the bucket "avatars", which is protected separately. If this one allows uploads, remove it after the launch: drop policy %I on storage.objects;', p.policyname)
    from pg_policies p
   where p.schemaname = 'storage' and p.tablename = 'objects' and p.policyname not like 'colab\_%'

  union all
  select 19, 'CHECK', 'Realtime policy made by hand', format('"%s" (%s, for %s)', p.policyname, lower(p.cmd), array_to_string(p.roles, ', ')),
         format('It could open the private channels. If nothing else needs it: drop policy %I on realtime.messages;', p.policyname)
    from pg_policies p
   where p.schemaname = 'realtime' and p.tablename = 'messages' and p.policyname not in ('colab_editor_receive', 'colab_editor_send')

  union all
  select 30, 'INFO', 'Policies that 0002 removes', format('"%s" on public.%I', p.policyname, p.tablename),
         'Nothing to do. The schema backup keeps a copy.'
    from pg_policies p cross join known k join migrations m on m.version = '0002' and not m.is_applied
   where p.schemaname = 'public' and p.tablename = any (k.core_tables)

  union all
  select 31, 'INFO', 'Other table that 0002 closes to visitors', format('public.%I', c.relname),
         'It has no row-level security, so anyone can use it now. If another app needs it, give it policies after the migrations.'
    from pg_class c cross join known k join migrations m on m.version = '0002' and not m.is_applied
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relrowsecurity
     and not c.relname = any (k.core_tables || k.board_tables)
     and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')

  union all
  select 32, 'INFO', 'Size of the database', pg_size_pretty(pg_database_size(current_database())),
         'The Free plan allows 500 MB. 0004 copies all file contents once, so leave room for that.'
),

-- Checks on the data ---------------------------------------------------------------------
-- Each query returns one text per finding.
data (ord, level, topic, needs, query, advice) as (
  values
  (40, 'STOP', 'Same username twice, ignoring upper and lower case', array['public.users.name'], $q$
      select format('%s: %s', lower(name), string_agg(format('%s (%s)', id, name), ', ' order by created_at)) from public.users
       where name is not null group by lower(name) having count(*) > 1 $q$,
   'Usernames become lowercase. Decide who keeps the name (usually the older account, listed first) and rename the others: update public.users set name = ''new-name'' where id = ''…'';'),

  (41, 'STOP', 'Same project name twice for one owner, ignoring case', array['public.projects.created_by'], $q$
      select format('owner %s: %s', created_by, string_agg(format('%s (%s)', id, name), ', ' order by created_at)) from public.projects
       where name is not null and created_by is not null group by created_by, lower(name) having count(*) > 1 $q$,
   'Rename all but one: update public.projects set name = ''new-name'' where id = ''…'';'),

  (42, 'STOP', 'Same person twice in one project', array['public.project_members.role'], $q$
      select format('project %s, user %s: %s', project_id, user_id,
                    string_agg(format('%s (%s, %s)', id, coalesce(role, 'no role'), coalesce("invitationStatus", 'no status')), ', ' order by created_at))
        from public.project_members where project_id is not null and user_id is not null group by project_id, user_id having count(*) > 1 $q$,
   'Keep the row that says "accepted" with the right role and remove the others: delete from public.project_members where id = ''…'';'),

  (43, 'STOP', 'Unknown member role', array['public.project_members.role', 'public.projects.created_by'], $q$
      select format('%s: "%s"', m.id, m.role) from public.project_members m left join public.projects p on p.id = m.project_id
       where m.role not in ('read', 'write', 'admin') and m.user_id is distinct from p.created_by $q$,
   'Choose read, write or admin: update public.project_members set role = ''read'' where id = ''…'';'),

  (44, 'STOP', 'Same file twice in one commit', array['public.file_tree.path', 'public.file_tree.commit_id'], $q$
      select format('commit %s, %s: %s', commit_id, path, string_agg(id::text, ', ' order by created_at)) from public.file_tree
       group by commit_id, path having count(*) > 1 $q$,
   'Keep the newest (listed last) and remove the others: delete from public.file_tree where id = ''…'';'),

  (45, 'STOP', 'Paths that become the same without their leading slashes', array['public.file_tree.path', 'public.file_tree.commit_id'], $q$
      select format('commit %s: %s', commit_id, string_agg(format('%s (%s)', id, path), ', ' order by created_at)) from public.file_tree
       where path like '/%' group by commit_id, regexp_replace(path, '^/+', '') having count(*) > 1 $q$,
   'Keep the newest (listed last) and remove the others: delete from public.file_tree where id = ''…'';'),

  (50, 'CHECK', 'File stored both with and without a leading slash', array['public.file_tree.path', 'public.file_tree.commit_id'], $q$
      select format('commit %s: %s (%s) and %s (%s)', a.commit_id, a.id, a.path, b.id, b.path)
        from public.file_tree a join public.file_tree b on b.commit_id = a.commit_id and b.path = regexp_replace(a.path, '^/+', '')
       where a.path like '/%' $q$,
   'Both would stay, and the one with the slash can''t be edited or deleted in the app. Compare their content and remove one: delete from public.file_tree where id = ''…'';'),

  (51, 'CHECK', 'File tree entry that is neither "file" nor "dir"', array['public.file_tree.type'], $q$
      select format('"%s": %s rows', type, count(*)) from public.file_tree where type not in ('file', 'dir') group by type $q$,
   'The app knows only these two. For folders: update public.file_tree set type = ''dir'' where type = ''…'';'),

  (52, 'CHECK', 'Username that is reserved for a page of the site', array['public.users.name'], $q$
      select format('%s (%s)', id, name) from public.users where lower(name) in
        ('api', 'auth', 'login', 'create-account', 'forgot-password', 'reset-password', 'profile', 'projects', 'new-project',
         'invites', 'u', 'settings', 'admin', '_next', 'static', 'public', 'support', 'help', 'about', 'pricing', 'security',
         'www', 'null', 'undefined') $q$,
   'Their repositories may be unreachable. Better rename them: update public.users set name = ''new-name'' where id = ''…'';'),

  (53, 'CHECK', 'Username that the new rules would refuse', array['public.users.name'], $q$
      select format('%s (%s)', id, name) from public.users where lower(name) !~ '^[a-z0-9_-]{3,20}$' $q$,
   'It keeps working, but invitation emails leave it out. They can choose a new one in their profile, or: update public.users set name = ''new-name'' where id = ''…'';'),

  (54, 'CHECK', 'Project name that the new rules would refuse', array['public.projects.name'], $q$
      select format('%s (%s)', id, name) from public.projects
       where name !~ '^[A-Za-z0-9._-]{1,100}$' or name like '.%' or name like '%.git' $q$,
   'Names with a slash can''t be opened. Others work, but rename them if you can: update public.projects set name = ''new-name'' where id = ''…'';'),

  (55, 'CHECK', 'Project without an owner or a name', array['public.projects.created_by'], $q$
      select id::text from public.projects where created_by is null or name is null $q$,
   'Nobody can open it. Set its owner, or leave it: update public.projects set created_by = ''<user id>'' where id = ''…'';'),

  (56, 'CHECK', 'Membership with an unknown status', array['public.project_members.role'], $q$
      select format('"%s": %s rows', coalesce("invitationStatus", ''), count(*)) from public.project_members
       where "invitationStatus" is null or "invitationStatus" not in ('invited', 'accepted', 'declined') group by "invitationStatus" $q$,
   'Only "accepted" gives access. If these people belong to the project: update public.project_members set "invitationStatus" = ''accepted'' where "invitationStatus" = ''…'';'),

  (57, 'CHECK', 'README that will no longer be shown', array['public.projects.readme'], $q$
      select format('%s projects', count(*)) from public.projects p where btrim(p.readme) <> '' having count(*) > 0 $q$,
   'The old version kept it in projects.readme; the new one shows the file README.md. The text stays in the database. Tell the owners, or copy it into a file by hand.'),

  (60, 'INFO', 'Members without a role', array['public.project_members.role', 'public.projects.created_by'], $q$
      select format('%s rows', count(*)) from public.project_members m left join public.projects p on p.id = m.project_id
       where m.role is null and m.user_id is distinct from p.created_by having count(*) > 0 $q$,
   '0002 gives them the role "read".'),

  (61, 'INFO', 'Accounts without a profile', array['public.users.id', 'auth.users.id'], $q$
      select format('%s accounts', count(*)) from auth.users a where not exists (select 1 from public.users u where u.id = a.id) having count(*) > 0 $q$,
   '0005 creates the missing profiles.'),

  (62, 'INFO', 'Old task board', array['public.tasks.id'], $q$
      select format('%s tasks', count(*)) from public.tasks $q$,
   'The optional migration 0003 deletes them for good.'),

  (63, 'INFO', 'Storage buckets', array['storage.buckets.public'], $q$
      select format('%s (%s)', id, case when public then 'public' else 'private' end) from storage.buckets $q$,
   'New pictures go to "avatars", which 0006 creates. Keep "profile-photo" if it is there: old pictures are loaded from it.')
),
data_results as (
  select d.ord, d.level, d.topic, r.found, d.advice
    from data d
   cross join lateral (
     select case when (select bool_and(exists (
                         select 1 from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
                          where n.nspname = split_part(need, '.', 1) and c.relname = split_part(need, '.', 2)
                            and a.attname = split_part(need, '.', 3) and not a.attisdropped))
                         from unnest(d.needs) need)
                 -- As JSON, because names can contain characters that XML doesn't allow.
                 then query_to_xml(format('select to_json(t.x)::text as x from (%s) t (x) limit 50', d.query), true, false, '') end as result
   ) q
   cross join lateral xmltable('/table/row' passing q.result columns x text path 'x') t
   cross join lateral (select (t.x::json) #>> '{}' as found) r
   where r.found is not null
),
results as (
  select * from structure
  union all
  select * from data_results
)
select level, topic, found, advice
  from (select 0 as ord, case when count(*) filter (where level = 'STOP') > 0 then 'STOP' else 'OK' end as level,
               'Result' as topic,
               format('%s to fix, %s to check', count(*) filter (where level = 'STOP'), count(*) filter (where level = 'CHECK')) as found,
               case when count(*) filter (where level = 'STOP') > 0
                    then 'Do not run the migrations yet. Fix every line marked STOP, then run this again.'
                    else 'Nothing here stops the migrations. Read the lines marked CHECK.' end as advice
          from results
        union all
        select * from results) r
 order by case when ord = 0 then 0 when level = 'STOP' then 1 when level = 'CHECK' then 2 else 3 end, ord, found;
