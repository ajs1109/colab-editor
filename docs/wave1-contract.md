# Wave 1 contract

Shared interface for the Wave 1 tasks (T04–T08) so they can be built in parallel.
If your task needs to deviate from this, stop and report back instead of improvising.

## Product decisions (owner, Dec 24 2026)

1. Task-board tables are dropped, in a **separate** migration (`0003`) the owner can skip.
2. Usernames can be changed after setup (with validation, uniqueness and a warning) — T14.
3. Live editing moves to Yjs — T15.
4. The unlinked code playground (`src/app/[username]/[repo]/file/**`) is deleted.

## Migration numbers (don't reuse)

| File | Task |
|---|---|
| `0002_constraints_rls.sql` | T04 |
| `0003_drop_taskboard.sql` | T04 |
| `0004_rpcs.sql` | T05 |
| `0005_auth_user_trigger.sql` | T08 |
| `0006_storage.sql` | T14 (Wave 2) |

DB test files: `supabase/tests/1x_*.test.sql` (T04), `2x_*` (T05), `3x_*` (T08).
Every migration must be idempotent and safe on the live database (existing rows may
violate new rules — see "Live data" below).

## Roles and helpers (T04 creates; everyone may call)

Project roles: `read` < `write` < `admin`; the project's `created_by` is the **owner**
and is treated as `admin` everywhere, whether or not a `project_members` row exists.

```sql
public.project_role(p_project_id uuid) returns text        -- 'owner'|'admin'|'write'|'read'|null for auth.uid()
public.can_read_project(p_project_id uuid) returns boolean -- is_public, or any role
public.can_write_project(p_project_id uuid) returns boolean-- owner/admin/write
public.can_admin_project(p_project_id uuid) returns boolean-- owner/admin
```
All `stable security definer set search_path = public`, `execute` granted to `anon,
authenticated`. Only accepted memberships (`"invitationStatus" = 'accepted'`) count.

## RLS summary (T04)

- `users`: select for everyone (row policy `true`) but **column grants exclude `email`**
  for `anon`/`authenticated`; update only own row; insert only own row (`id = auth.uid()`).
  Code must therefore never `select('*')` from `users` — list columns. Your own email
  comes from `supabase.auth.getUser()`.
- `projects`: select if `can_read_project(id)`; insert if `created_by = auth.uid()`;
  update if `can_admin_project(id)`; delete if owner.
- `project_members`: select if `can_read_project(project_id)` or `user_id = auth.uid()`;
  insert/delete if `can_admin_project(project_id)`; update if admin, or the invitee
  changing only their own `"invitationStatus"`.
- `commits`, `file_tree`, `file_changes`: select if `can_read_project(project_id)`
  (`file_changes` via its commit); insert if `can_write_project`; **no update/delete**.

## RPCs (T05 creates in `0004_rpcs.sql`)

All `security invoker` (RLS applies to the caller), `language plpgsql`,
`execute` granted to `authenticated` (and `anon` for `files_at_commit`).
Errors use PostgREST's `PTxyz` SQLSTATE convention so the HTTP status is `xyz`.

```sql
public.create_project(p_name text, p_description text, p_is_public boolean, p_readme text)
  returns uuid
  -- owner = auth.uid() (raise PT401 'not authenticated' if null)
  -- validates name ^[A-Za-z0-9._-]{1,100}$ (PT400 'invalid project name')
  -- duplicate name for this owner (case-insensitive) -> PT409 'project already exists'
  -- inserts project, owner membership (role 'admin', accepted, joined_at now()),
  -- initial commit 'Initial commit', and README.md (file_tree + file_changes 'added')
  -- when p_readme is non-empty. Returns the project id.

public.create_commit(p_project_id uuid, p_message text, p_parent_commit_id uuid,
                     p_tree jsonb, p_changes jsonb)
  returns uuid
  -- committer = auth.uid() (PT401 if null); PT403 if not can_write_project
  -- p_parent_commit_id must equal the project's current head (latest committed_at),
  --   else PT409 'stale parent commit' (head may be null only for an empty project)
  -- p_tree: array of file_tree rows {path,name,type,content,size,extension,mime_type,is_deleted}
  -- p_changes: array of file_changes rows {path,change_type,old_path,new_path,old_content,
  --   new_content,additions,deletions}; file_id is resolved by matching path in p_tree
  -- single transaction; returns the new commit id

public.files_at_commit(p_project_id uuid, p_commit_id uuid default null)
  returns table (id uuid, path text, name text, type text, content text,
                 size integer, extension text)
  -- latest non-deleted row per path at or before the commit (default: head),
  -- same semantics as getFilesAtCommit in src/utils/supabase/repo-files.ts
```

`src/utils/supabase/repo-files.ts` keeps its exported API (`getRepoAccess`,
`getFilesAtCommit`, `getFileAtLatestCommit`, `createCommit`, `normalizePath`,
`countLineChanges`, `RepoError`, `RepoChange`) but calls these RPCs (T05).
`createCommit` gains an optional `baseCommitId`; when omitted it uses the current head.

## HTTP API (T07)

`POST /api/projects` body `{ name, description, isPublic, readme }` →
`201 { id, url: "/<username>/<name>" }`, or `{ error }` with 400/401/409.
Server reads the user from the session; never from the body.

## File ownership in Wave 1 (stay inside yours)

| Task | Owns |
|---|---|
| T04 | `supabase/migrations/0002_*`, `0003_*`, `supabase/tests/1x_*`, delete `src/supabase/**` |
| T05 | `supabase/migrations/0004_*`, `supabase/tests/2x_*`, `src/utils/supabase/repo-files.ts` (+ its test), `src/test/fake-supabase.ts` |
| T06 | `src/utils/supabase/functions/projects.ts`, `src/utils/projects.ts`, `src/utils/users.ts`, `src/server/**` (new), `src/middleware.ts`, `src/utils/supabase/middleware.ts`, server pages that only need their data call swapped (`src/app/projects/page.tsx`, `src/app/profile/page.tsx`, `src/app/profile/[profileId]/page.tsx`, `src/app/[username]/[repo]/**/page.tsx`) |
| T07 | `src/app/new-project/**`, `src/app/api/projects/**`, `package.json`/lockfile (only to add `react-markdown`, `remark-gfm`) |
| T08 | `src/utils/auth.ts`, `src/app/login/**`, `src/app/create-account/**`, `src/app/forgot-password/**`, `src/app/auth/**`, `supabase/migrations/0005_*`, `supabase/tests/3x_*` |

Cross-task leftovers are cleaned up by the coordinator after merging:
`createProject` in `functions/projects.ts` (T07 stops using it; T06 leaves it),
`captureUserDetails` in `utils/users.ts` (T08 stops calling it; T06 leaves it).

## Live data

The hosted DB has real rows. Migrations must not fail on them:
- Backfill `project_members.role = 'admin'` for owner rows with a null role.
- Before adding unique/format constraints on `users.name` or project names, normalise
  what can be normalised (e.g. `lower()` usernames) and, if conflicts remain, `raise
  exception` listing the offending rows so the owner can fix them, rather than
  silently changing data. Use `not valid` for check constraints on existing data.

## Verification every task must run

`npm test`, `npm run typecheck`, `npx next lint` (no errors), `npm run test:db`, and
`npx next build` with placeholder env (`NEXT_PUBLIC_SUPABASE_URL`,
`NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_SUPABASE_STORAGE_URL`, `RESEND_API_KEY`).
