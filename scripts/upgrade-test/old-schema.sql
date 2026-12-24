-- A plausible copy of the live database before any migration of this repository.
-- Used by scripts/upgrade-test/run.mjs.
--
-- What it is based on:
--   * core tables: the dashboard dump src/supabase/definitions.sql (deleted in 60fcb25);
--   * is_public, commits, file_tree, file_changes: the types that were generated from the live
--     database (src/types/database.ts, deleted in d6266e7), including which columns may be null;
--   * the two functions: the calls in the old code. Their bodies are guesses.
-- Everything after "Guesses" is made up: things people commonly add in the dashboard, chosen
-- because they get in the way. The real database will differ.

create table public.users (
  id uuid not null,
  created_at timestamptz not null default now(),
  email text,
  name text,
  description text,
  avatar varchar,
  updated_at timestamptz,
  links jsonb[],
  provider text,
  constraint users_pkey primary key (id),
  constraint users_id_fkey foreign key (id) references auth.users (id) on delete cascade
);

create table public.projects (
  id uuid not null default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz,
  name text,
  description text,
  readme text,
  created_by uuid,
  closed boolean,
  is_public boolean default false,
  constraint projects_pkey primary key (id),
  constraint projects_created_by_fkey foreign key (created_by) references auth.users (id) on delete cascade,
  constraint projects_created_by_fkey1 foreign key (created_by) references public.users (id) on delete cascade
);

create table public.project_members (
  created_at timestamptz not null default now(),
  project_id uuid,
  user_id uuid,
  role text,
  "invitationStatus" text,
  invited_at timestamptz,
  joined_at timestamptz,
  id uuid not null default gen_random_uuid(),
  updated_at timestamptz,
  constraint project_members_pkey primary key (id),
  constraint project_members_id_key unique (id),
  constraint project_members_project_id_fkey foreign key (project_id) references public.projects (id) on delete cascade,
  constraint project_members_user_id_fkey foreign key (user_id) references auth.users (id) on delete cascade,
  constraint project_members_user_id_fkey1 foreign key (user_id) references public.users (id) on delete cascade
);

-- The task board, shortened: the tables that refer to each other and to projects.
create table public.labels (id uuid primary key default gen_random_uuid(), label text, project_id uuid references public.projects (id) on delete cascade);
create table public.priorities (id uuid primary key default gen_random_uuid(), label text, project_id uuid references public.projects (id) on delete cascade);
create table public.sizes (id uuid primary key default gen_random_uuid(), label text, project_id uuid references public.projects (id) on delete cascade);
create table public.statuses (id uuid primary key default gen_random_uuid(), label text, project_id uuid references public.projects (id) on delete cascade);
create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references public.projects (id) on delete cascade,
  status_id uuid references public.statuses (id) on delete cascade,
  created_by uuid references public.users (id) on delete cascade,
  priority uuid references public.priorities (id) on delete set null,
  size uuid references public.sizes (id) on delete set null,
  title text
);
create table public.activities (id uuid primary key default gen_random_uuid(), task_id uuid references public.tasks (id) on delete cascade, content jsonb[]);
create table public.comments (id uuid primary key default gen_random_uuid(), task_id uuid references public.tasks (id) on delete cascade, content text);
create table public.task_assignees (id uuid primary key default gen_random_uuid(), task_id uuid references public.tasks (id) on delete cascade, user_id uuid references public.users (id) on delete cascade);
create table public.task_labels (id uuid primary key default gen_random_uuid(), task_id uuid references public.tasks (id) on delete cascade, label_id uuid references public.labels (id) on delete cascade);

create table public.commits (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  message text not null,
  committer_id uuid not null references public.users (id),
  parent_commit_id uuid references public.commits (id),
  committed_at timestamptz default now(),
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
create table public.file_tree (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  commit_id uuid not null references public.commits (id) on delete cascade,
  parent_id uuid references public.file_tree (id) on delete cascade,
  path text not null,
  name varchar(255) not null,      -- a guess, like the next two: the old types don't tell varchar from text
  type varchar(10) not null,
  content text,
  encoding text default 'utf-8',
  extension varchar(50),
  mime_type text,
  size integer,
  created_at timestamptz default now(),
  constraint file_tree_path_commit_id_key unique (path, commit_id) -- the old code's upsert needs it
);
create table public.file_changes (
  id uuid primary key default gen_random_uuid(),
  commit_id uuid not null references public.commits (id) on delete cascade,
  file_id uuid not null references public.file_tree (id) on delete cascade,
  change_type text not null check (change_type in ('added', 'modified', 'deleted', 'renamed')),
  old_path text,
  new_path text,
  old_content text,
  new_content text,
  additions integer default 0,
  deletions integer default 0,
  created_at timestamptz default now()
);

create function public.get_project_files_at_commit(target_project_id uuid, target_commit_id uuid)
returns setof public.file_tree language sql security definer as $$
  select distinct on (f.path) f.* from public.file_tree f join public.commits c on c.id = f.commit_id
   where f.project_id = target_project_id
     and c.committed_at <= (select t.committed_at from public.commits t where t.id = target_commit_id)
   order by f.path, c.committed_at desc
$$;
create function public.create_commit_with_changes(
  project_id uuid, committer_id uuid, parent_commit_id uuid, commit_message text, changes jsonb
) returns uuid language sql security definer as $$
  insert into public.commits (project_id, committer_id, parent_commit_id, message) values ($1, $2, $3, $4) returning id
$$;

-- Guesses ---------------------------------------------------------------------------------

-- Row-level security is on, as in the old dump, with the kind of policy the dashboard offers.
do $$
declare
  t text;
begin
  foreach t in array array['users', 'projects', 'project_members', 'commits', 'file_tree', 'file_changes',
                           'tasks', 'labels', 'priorities', 'sizes', 'statuses', 'activities', 'comments',
                           'task_assignees', 'task_labels'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "Enable all access for everyone" on public.%I for all using (true) with check (true)', t);
  end loop;
end
$$;

create table public.notes (id bigint generated always as identity primary key, body text); -- without RLS

-- Runs with its owner's rights, so it shows email addresses whatever the policies on users say.
create view public.member_directory as
  select u.name, u.email, m.project_id from public.project_members m join public.users u on u.id = m.user_id;

create function public.find_user_by_email(p_email text) returns uuid
language sql security definer as $$ select id from public.users where email = p_email $$;

-- The usual sign-up trigger. It sets a name that the new rules refuse.
create function public.handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.users (id, email, name, avatar, provider)
  values (new.id, new.email, new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'avatar_url',
          new.raw_app_meta_data ->> 'provider');
  return new;
end
$$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

insert into storage.buckets (id, name, public) values ('profile-photo', 'profile-photo', true); -- what the old code uploads to
create policy "Anyone can upload" on storage.objects for insert to public with check (true);
