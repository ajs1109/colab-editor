-- Awkward rows for old-schema.sql. Ids are numbered so that messages are easy to follow.
-- Used by scripts/upgrade-test/run.mjs.

-- Accounts. The trigger creates the public.users rows, as on the live site.
insert into auth.users (id, email, raw_user_meta_data, raw_app_meta_data, email_confirmed_at, created_at, updated_at) values
  ('00000000-0000-4000-8000-000000000001', 'ada@example.test', '{"full_name": "Ada"}', '{"provider": "github"}', now(), now(), now()),
  ('00000000-0000-4000-8000-000000000002', 'ada2@example.test', '{"full_name": "ada"}', '{"provider": "email"}', now(), now(), now()),
  ('00000000-0000-4000-8000-000000000003', 'john@example.test', '{"full_name": "John Doe"}', '{"provider": "google"}', now(), now(), now()),
  ('00000000-0000-4000-8000-000000000004', 'admin@example.test', '{"full_name": "admin"}', '{"provider": "email"}', now(), now(), now()),
  ('00000000-0000-4000-8000-000000000005', 'noname@example.test', '{}', '{"provider": "email"}', now(), now(), now()),
  ('00000000-0000-4000-8000-000000000006', 'norow@example.test', '{"avatar_url": "https://example.test/a.png"}', '{"provider": "google"}', now(), now(), now());
delete from public.users where id = '00000000-0000-4000-8000-000000000006'; -- an account without a row

insert into public.projects (id, name, created_by, is_public, closed, readme) values
  ('00000000-0000-4000-8000-0000000000a1', 'site', '00000000-0000-4000-8000-000000000001', true, false, '<h1>Old readme</h1>'),
  ('00000000-0000-4000-8000-0000000000a2', 'Site', '00000000-0000-4000-8000-000000000001', false, null, null),
  ('00000000-0000-4000-8000-0000000000a3', 'My Project', '00000000-0000-4000-8000-000000000003', false, true, null),
  ('00000000-0000-4000-8000-0000000000a4', 'orphan', null, false, false, null),
  ('00000000-0000-4000-8000-0000000000a5', 'no-commits', '00000000-0000-4000-8000-000000000003', null, false, null);

insert into public.project_members (id, project_id, user_id, role, "invitationStatus") values
  ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-000000000001', null, 'accepted'),    -- the owner
  ('00000000-0000-4000-8000-0000000000b2', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-000000000003', 'write', 'accepted'),
  ('00000000-0000-4000-8000-0000000000b3', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-000000000003', 'read', 'invited'),    -- twice
  ('00000000-0000-4000-8000-0000000000b4', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-000000000004', 'Editor', 'accepted'),  -- unknown role
  ('00000000-0000-4000-8000-0000000000b5', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-000000000005', null, 'pending');       -- unknown status

insert into public.commits (id, project_id, message, committer_id, committed_at) values
  ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000a1', 'Initial commit', '00000000-0000-4000-8000-000000000001', '2025-06-01'),
  ('00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-0000000000a1', 'same moment', '00000000-0000-4000-8000-000000000001', '2025-06-02'),
  ('00000000-0000-4000-8000-0000000000c3', '00000000-0000-4000-8000-0000000000a1', 'same moment', '00000000-0000-4000-8000-000000000003', '2025-06-02'),
  ('00000000-0000-4000-8000-0000000000c4', '00000000-0000-4000-8000-0000000000a3', 'no time', '00000000-0000-4000-8000-000000000003', null);

insert into public.file_tree (id, project_id, commit_id, path, name, type, content, extension, size) values
  ('00000000-0000-4000-8000-0000000000d1', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000c1', 'src', 'src', 'dir', null, null, 0),
  ('00000000-0000-4000-8000-0000000000d2', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000c1', '/src/a.ts', 'a.ts', 'file', 'one', 'ts', 3),
  ('00000000-0000-4000-8000-0000000000d3', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000c1', 'src/a.ts', 'a.ts', 'file', 'two', 'ts', 3), -- the same file, saved twice
  ('00000000-0000-4000-8000-0000000000d4', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000c2', '/b.txt', 'b.txt', 'file', 'é😀', 'txt', 2),   -- bytes and characters differ
  ('00000000-0000-4000-8000-0000000000d5', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000c2', '//b.txt', 'b.txt', 'file', 'x', 'txt', 1),   -- collides once the slashes are gone
  ('00000000-0000-4000-8000-0000000000d6', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000c3', 'gone.txt', 'gone.txt', 'file', null, 'txt', null);

insert into public.file_changes (commit_id, file_id, change_type, new_path, new_content, additions) values
  ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d2', 'added', '/src/a.ts', 'one', 1),
  ('00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-0000000000d4', 'added', '/b.txt', 'é😀', 1);

insert into public.tasks (project_id, title) values ('00000000-0000-4000-8000-0000000000a1', 'A task');
insert into public.notes (body) values ('left over');

-- As autovacuum does, so that there are statistics to be removed (0009, section 10).
analyze;
