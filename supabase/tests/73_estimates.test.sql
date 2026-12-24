-- The planner's estimates, which the API gives to anybody, must not tell what is in private
-- projects (0009, section 10).
begin;
\ir 40_collab_fixtures.sql

create function tests.known_columns() returns text language sql as $$
  select string_agg(s.tablename || '.' || s.attname, ', ' order by 1)
    from pg_stats s
    join information_schema.columns c on (c.table_schema, c.table_name, c.column_name) = (s.schemaname, s.tablename, s.attname)
   where s.schemaname = 'public' and s.tablename in ('projects', 'commits', 'file_tree', 'file_changes', 'blobs')
     and c.data_type in ('text', 'character varying')
     and (s.tablename, s.attname) not in (('file_tree', 'type'), ('file_changes', 'change_type'))
$$;
create function tests.triggers() returns text language sql as $$
  select string_agg(pg_get_triggerdef(oid), E'\n' order by tgname) from pg_trigger where tgrelid = 'public.projects'::regclass and not tgisinternal
$$;

-- New statistics aren't collected ...
analyze public.projects, public.commits, public.file_tree, public.file_changes, public.blobs;
select tests.expect_value('select count(*) > 0 from pg_stats where schemaname = ''public'' and tablename = ''file_tree''', 'true');
select tests.expect_value('tests.known_columns()', null);

-- ... and old ones are removed, along with nothing else.
alter table public.projects alter column name set statistics 100, alter column description set statistics 100;
alter table public.file_tree alter column path set statistics 100;
analyze public.projects, public.file_tree;
select tests.expect_value('tests.known_columns() like ''%file_tree.path%projects.name%''', 'true');
select set_config('t.triggers', tests.triggers(), true);
\ir ../migrations/0009_limits.sql
select tests.expect_value('tests.known_columns()', null);
select tests.expect_value('tests.triggers() = current_setting(''t.triggers'')', 'true');

rollback;
