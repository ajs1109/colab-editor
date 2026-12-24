-- Shared by the 1x tests: `\ir 10_fixtures.sql` right after `begin;`.
-- Everything here, helper functions included, disappears with the final rollback.
--
-- Users (id ends in):  a1 owner   a2 admin   a3 writer   a4 reader
--                      a5 invited (pending)  a6 declined a7 outsider
-- Projects:            b1 private  b2 public (no members), both owned by a1
-- History:             private: c1, c2 (head)   public: c3 (head)

-- Runs a statement that must fail with this SQLSTATE and a message containing this text.
create function tests.expect_error(stmt text, state text, message text) returns void
language plpgsql as $$
declare
  got_state   text;
  got_message text;
begin
  begin
    execute stmt;
  exception when others then
    got_state := sqlstate;
    got_message := sqlerrm;
  end;
  if got_state is null then
    raise exception 'expected % (%), but it succeeded: %', state, message, stmt;
  elsif got_state <> state or position(message in got_message) = 0 then
    raise exception 'expected % (%), got % (%): %', state, message, got_state, got_message, stmt;
  end if;
end
$$;

-- Runs a statement that must succeed and return or affect exactly this many rows.
create function tests.expect_rows(stmt text, expected bigint) returns void
language plpgsql as $$
declare
  got bigint;
begin
  execute stmt;
  get diagnostics got = row_count;
  if got <> expected then
    raise exception 'expected % row(s), got %: %', expected, got, stmt;
  end if;
end
$$;

create function tests.expect_value(expr text, expected text) returns void
language plpgsql as $$
declare
  got text;
begin
  execute 'select (' || expr || ')::text' into got;
  if got is distinct from expected then
    raise exception 'expected %, got %: %', coalesce(expected, 'null'), coalesce(got, 'null'), expr;
  end if;
end
$$;

-- What p_changes has to say about p_tree.
create function tests.changes(p_project uuid, p_tree jsonb) returns jsonb
language sql stable security definer as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'path', x.path,
           'change_type', case when not x.was then 'added' when x.is then 'modified' else 'deleted' end,
           'old_path', case when x.was then x.path end, 'new_path', case when x.is then x.path end)), '[]')
    from (select t.path, t.type = 'file' and t.is_deleted is not true as is,
                 coalesce((select f.type = 'file' and not f.is_deleted from public.file_tree f
                            where f.project_id = p_project and f.path = t.path order by f.commit_seq desc limit 1), false) as was
            from jsonb_to_recordset(p_tree) as t (path text, type text, is_deleted boolean)) x
   where x.is or x.was
$$;
grant execute on function tests.changes(uuid, jsonb) to anon, authenticated;

-- These fixtures write public.users themselves, so skip the trigger from 0005.
alter table auth.users disable trigger user;
insert into auth.users (id, email)
select ('00000000-0000-0000-0000-0000000000a' || n)::uuid, 'user' || n || '@example.com'
  from generate_series(1, 7) n;
insert into public.users (id, email, name)
select ('00000000-0000-0000-0000-0000000000a' || n)::uuid, 'user' || n || '@example.com',
       (array['olivia', 'adam', 'wendy', 'rita', 'ivan', 'dana', 'oscar'])[n]
  from generate_series(1, 7) n;

insert into public.projects (id, name, created_by, is_public) values
  ('00000000-0000-0000-0000-0000000000b1', 'secret', '00000000-0000-0000-0000-0000000000a1', false),
  ('00000000-0000-0000-0000-0000000000b2', 'open',   '00000000-0000-0000-0000-0000000000a1', true);

-- The owner deliberately has no membership row.
insert into public.project_members (project_id, user_id, role, "invitationStatus") values
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a2', 'admin', 'accepted'),
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a3', 'write', 'accepted'),
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a4', 'read',  'accepted'),
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a5', 'read',  'invited'),
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a6', 'admin', 'declined');

insert into public.commits (id, project_id, message, committer_id, seq) values
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000b1', 'one', '00000000-0000-0000-0000-0000000000a1', 1),
  ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000b1', 'two', '00000000-0000-0000-0000-0000000000a1', 2),
  ('00000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0000-0000000000b2', 'one', '00000000-0000-0000-0000-0000000000a1', 1);
update public.projects set head_commit_id = '00000000-0000-0000-0000-0000000000c2' where id = '00000000-0000-0000-0000-0000000000b1';
update public.projects set head_commit_id = '00000000-0000-0000-0000-0000000000c3' where id = '00000000-0000-0000-0000-0000000000b2';

insert into public.file_tree (id, project_id, commit_id, commit_seq, path, name, type, content) values
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000c1', 1, 'a.txt', 'a.txt', 'file', 'secret text'),
  ('00000000-0000-0000-0000-0000000000d3', '00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000c3', 1, 'a.txt', 'a.txt', 'file', 'open text');
insert into public.file_changes (commit_id, file_id, change_type, new_path, new_content) values
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d1', 'added', 'a.txt', 'secret text'),
  ('00000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0000-0000000000d3', 'added', 'a.txt', 'open text');
