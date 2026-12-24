# Wave 1 contract

> **Historical.** This was the working agreement while version 1.0 was built, in December 2026. What is true now is in
> [ARCHITECTURE.md](ARCHITECTURE.md), the migrations and the code. It is kept because comments in migrations, which don't
> change once released, refer to it and because it has the reasons for some details.

Shared interface for Wave 1 (T04–T08, T15a). Revised Dec 24, 2026 after the architecture
review. **Where this file and `ROADMAP.md` disagree, this file wins.**
If your task needs to deviate, stop and report back instead of improvising.

## Product decisions (owner, Dec 24 2026)

1. Task-board tables are dropped, in a **separate** migration (`0003`) the owner can skip.
2. Usernames can be changed after setup (validation, uniqueness, a warning) — T14.
3. Live editing moves to Yjs — T15.
4. The code playground is deleted (done).
5. File contents are stored once per project in `blobs`, keyed by hash — T05.

## Order

- **Phase A (parallel):** T04, T07, T08, T15a.
- **Phase B (after T04 is merged, parallel):** T05, T06.

**Release note:** migrations 0002–0005 and the Wave 1 code must go live together. The old
code writes tables directly and reads `users.email`, which the new permissions forbid.

## Migration numbers (don't reuse)

| File | Task |
|---|---|
| `0002_constraints_rls.sql` | T04 |
| `0003_drop_taskboard.sql` | T04 |
| `0004_rpcs.sql` | T05 |
| `0005_auth_user_trigger.sql` | T08 |
| `0006_storage.sql` | T14 (Wave 2) |
| `0007_collab.sql` | T26 (Wave 2) |
| `0008_invites.sql` | T12 (Wave 2) |
| `0009_limits.sql` | T28 (Wave 3) |

DB test files: `supabase/tests/1x_*.test.sql` (T04), `2x_*` (T05), `3x_*` (T08),
`9x_meta.test.sql` (T04 creates, see below). `supabase/tests/auth_stub.sql` and
`scripts/db-test.sh` belong to the coordinator.
Every migration must be idempotent and safe on the live database (see "Live data").

## Rules for every SQL function

- `security definer set search_path = ''`, every name schema-qualified. Extension
  functions live in schema `extensions`; prefer built-ins (`sha256()`, `gen_random_uuid()`).
- Supabase grants `execute` on new functions to `anon` and `authenticated` by default, so
  revoking from `public` is not enough:
  `revoke all on function … from public, anon, authenticated;` then grant what is needed.
- The actor is always `auth.uid()`, never a parameter.
- Errors use `raise exception '…' using errcode = 'PTxyz'` → HTTP status `xyz`. Never raise
  `40001`: PostgREST retries it.
- Helpers sit in the exposed `public` schema on purpose: they only reveal the caller's own access.

## Roles and helpers (T04 creates; everyone may call)

Project roles: `read` < `write` < `admin`; the project's `created_by` is the **owner**
and counts as `admin` everywhere, with or without a `project_members` row.
Only accepted memberships (`"invitationStatus" = 'accepted'`) count.

```sql
public.project_role(p_project_id uuid) returns text        -- 'owner'|'admin'|'write'|'read'|null for auth.uid()
public.can_read_project(p_project_id uuid) returns boolean -- is_public, or any role
public.can_write_project(p_project_id uuid) returns boolean-- owner/admin/write
public.can_admin_project(p_project_id uuid) returns boolean-- owner/admin
public.respond_to_invite(p_project_id uuid, p_accept boolean) returns void
  -- PT401 if signed out; PT404 if the caller has no pending ('invited') row. Sets only
  -- "invitationStatus" ('accepted'|'declined'), joined_at and updated_at on the caller's row.
```
Helpers are `stable`, executable by `anon, authenticated`; `respond_to_invite` by
`authenticated` only. Helpers always return true/false, never null.

## Schema additions (T04)

```sql
alter table public.projects  add column if not exists head_commit_id uuid references public.commits(id) on delete set null;
alter table public.commits   add column if not exists seq bigint;         -- 1,2,3… per project; not null after backfill
alter table public.file_tree add column if not exists commit_seq bigint;  -- copy of the commit's seq; not null after backfill
create unique index if not exists commits_project_seq_key on public.commits (project_id, seq);
create index if not exists file_tree_project_path_seq_idx on public.file_tree (project_id, path, commit_seq desc);
```
Backfill `seq` with `row_number()` per project ordered by `committed_at, created_at, id`; head
= highest seq. Re-running must not renumber. **`seq` is the only ordering of history from now
on**; never order by `committed_at`. `projects` and `commits` now reference each other twice,
so PostgREST embeds between them must name the foreign key.

Also: unique `(created_by, lower(name))` on `projects`; unique `name` on `users`; unique
`(project_id, user_id)` on `project_members`; `role in ('read','write','admin')`.

## Names (T04, enforced by triggers when `name` is inserted or changed)

Triggers rather than check constraints, so a legacy row with an old-style name can still have
its other columns updated.

- **Username:** lowercase, `^[a-z0-9_-]{3,20}$`, else PT400. `null` is allowed (new accounts
  have no name until `/profile/setup`). Names in `public.reserved_names(name text primary key)`
  → PT409. That table has RLS on, and is readable by everyone.
- **Reserved:** api, auth, login, create-account, forgot-password, reset-password, profile,
  projects, new-project, invites, u, settings, admin, _next, static, public, support, help,
  about, pricing, security, www, null, undefined.
- **Project:** `^[A-Za-z0-9._-]{1,100}$`, not starting with `.`, not ending in `.git`, else PT400.

## Permissions (T04)

RLS on **every** table in `public`. RLS cannot restrict columns, so privileges do:
`revoke all` on each table from `anon, authenticated`, then grant exactly this.

| Table | anon + authenticated select | authenticated write |
|---|---|---|
| `users` | all rows, all columns **except `email`** | update own row: `name, description, avatar, links, updated_at` |
| `projects` | `can_read_project(id)` | update if admin: `name, description, is_public, closed, updated_at`; delete if owner. No insert. |
| `project_members` | `can_read_project(project_id)` or own row | insert if admin; update (`role`, `"invitationStatus"`, `invited_at`, `joined_at`, `updated_at`) if admin; delete if admin or own row. **Invitees cannot update their row**, they call `respond_to_invite`. |
| `commits`, `file_tree`, `file_changes`, `blobs` | `can_read_project(…)` | **none**: written only by the RPCs |

An admin inserting or updating a member may not set `"invitationStatus" = 'accepted'` for
someone who has not accepted (`with check`/trigger); otherwise people can be added without consent.

Consequences for app code: never `select('*')` or embed `email` from `users`; your own email
comes from `supabase.auth.getUser()`; nobody inserts `users`, `projects` or `commits` directly.

`supabase/tests/90_meta.test.sql` (T04) asserts from the catalogs, so later migrations are
covered too: every `public` table has RLS on; every `security definer` function in `public`
sets `search_path`; `anon`/`authenticated` hold no insert/update/delete on `commits`,
`file_tree`, `file_changes`, `blobs` (skip a table that doesn't exist yet).

## Storage of contents and RPCs (T05, `0004_rpcs.sql`)

```sql
create table if not exists public.blobs (
  project_id uuid not null references public.projects(id) on delete cascade,
  sha256     text not null,      -- encode(sha256(convert_to(content,'UTF8')),'hex')
  size       integer not null,   -- octet_length
  content    text not null,
  primary key (project_id, sha256)
);
-- file_tree.blob_sha, file_changes.old_blob_sha, file_changes.new_blob_sha: text null
```
Per project, so nobody can probe whether another project holds some content. Backfill from
`file_tree.content` and `file_changes.old_content/new_content`. Those columns stay but are no
longer written or read; a later migration drops them.

```sql
public.create_project(p_name text, p_description text, p_is_public boolean, p_readme text) returns uuid
  -- PT401 signed out; PT400 bad name; PT409 'project already exists' (case-insensitive, per owner)
  -- project + owner membership (admin, accepted) + 'Initial commit' (seq 1, head)
  -- + README.md when p_readme is non-empty

public.create_commit(p_project_id uuid, p_message text, p_parent_commit_id uuid,
                     p_tree jsonb, p_changes jsonb) returns uuid
  -- PT401 signed out; PT404 if not can_read_project; PT403 if not can_write_project
  -- select head_commit_id … from public.projects where id = p_project_id FOR UPDATE, then
  --   p_parent_commit_id must be "not distinct from" the head, else PT409 'stale parent commit'
  -- seq = head seq + 1, committed_at = now(), then moves projects.head_commit_id
  -- p_tree:    [{path,name,type,content?,blob_sha?,size,extension,mime_type,is_deleted}]
  --            a live file has exactly one of content (new text) or blob_sha (a blob already in
  --            this project, e.g. a rename); size is recomputed by the server
  -- p_changes: [{path,change_type,old_path,new_path,additions,deletions}]
  --            file_id and both blob shas are resolved by the server, not trusted from input

public.files_at_commit(p_project_id uuid, p_commit_id uuid default null)
  returns table (id uuid, path text, name text, type text, size integer, extension text, blob_sha text)
  -- newest live row per path at or before the commit (default head). NO content.
  -- PT404 if not readable, or if the commit isn't in this project

public.file_at_commit(p_project_id uuid, p_path text, p_commit_id uuid default null)
  returns table (id uuid, path text, name text, type text, size integer, extension text,
                 blob_sha text, content text, commit_id uuid)   -- 0 or 1 row
```
Granted to `authenticated`; the two read functions also to `anon`.

Limits, enforced in SQL and mirrored in the commit route for friendlier errors:
- PT413: a file over 1,048,576 bytes, over 500 tree rows, or over 4 MB of content per commit.
- PT422: a path that is empty, over 1024 bytes, has a segment over 255 bytes, a control
  character, a backslash, an empty segment, a leading `/`, or a `.`/`..` segment. The route also
  rejects content containing U+0000, which Postgres cannot store.

### `src/utils/supabase/repo-files.ts` after T05

Keeps `getRepoAccess`, `normalizePath`, `countLineChanges`, `RepoError`, `RepoChange`,
`getFilesAtCommit`, `getFileAtLatestCommit`, `createCommit`, `getBlobContents`.
- `getFilesAtCommit(supabase, projectId, commitId?)` returns files **without `content`**, with `blob_sha`.
- `getFileAtCommit(supabase, projectId, path, commitId?)` is new and returns one file with
  content; `getFileAtLatestCommit` stays as a shorthand.
- `getBlobContents(supabase, projectId, shas)` → `Map<sha, content>` (already landed).
- `createCommit` takes an optional `baseCommitId` (default: current head) and no longer takes `committerId`.
- `getRepoAccess` lowercases the username.
- `RepoError.status` comes from the `PTxyz` code.

T26 later adds `p_docs` to `create_commit`. It must drop the old signature, not add an overload.

## HTTP API (T07)

`POST /api/projects` body `{ name, description, isPublic, readme }` →
`201 { id, url: "/<username>/<name>" }`, or `{ error }` with 400/401/409.
The user comes from the session, never the body. If the user has no username yet: 409 with
`{ error, redirect: "/profile/setup" }`. Calls the `create_project` RPC; test with a mocked client.

## Live-editing core (T15a)

`src/lib/collab/**`, no database and no UI wiring; `useCollaboration.ts` and `EditPage.tsx` stay untouched.

- `transport.ts`: `CollabTransport { send(event, bytes), on(event, cb) → unsubscribe, status, onStatus(cb), close() }`
  and `MemoryTransport` on a shared hub that can drop, duplicate, reorder and delay, seeded and
  driven by a manual clock. `SupabaseTransport` comes in Wave 2 (T15b).
- `store.ts`: `CollabStore { open(seed), push(generation, update), compact(...) }` matching the
  planned T26 RPCs, plus an in-memory version. `open` returns the **winning** state; a client
  whose seed lost discards its doc and loads the winner, so text is never duplicated.
- `provider.ts`: on open load from the store, then subscribe. Exchange state vectors on
  subscribe, every 30 s, on reconnect and on focus. Batch local updates with `Y.mergeUpdates`
  (~80 ms to peers, ~1.5 s to the store, and on `pagehide`). For updates over 150 KB, store
  first and broadcast only a "pull" notice. Send awareness (`y-protocols/awareness`) at most
  every 120 ms. Remote bytes are untrusted: malformed input is dropped, never thrown. A failed
  push is kept and retried.
- `monaco-binding.ts`: adapted from y-monaco 0.1.6 (MIT, keep the notice). Takes the `monaco`
  namespace as an argument; imports `monaco-editor` as types only. LF line endings. Cursor
  colours are computed locally from the user id (`colorForUser`), never taken from peers; names
  are escaped. Undo uses `Y.UndoManager` limited to local edits.
- Done when a `fast-check` test passes: 3 clients, random interleaved edits, 20%
  drop/duplicate/reorder, one late joiner, two simultaneous seeds; all converge and equal a
  replay from the store.

## File ownership (stay inside yours)

No Wave 1 task touches `package.json` or the lockfile; every dependency is already installed.

| Task | Owns |
|---|---|
| T04 | `supabase/migrations/0002_*`, `0003_*`, `supabase/tests/1x_*`, `90_meta.test.sql`, delete `src/supabase/**` |
| T05 | `supabase/migrations/0004_*`, `supabase/tests/2x_*`, `src/utils/supabase/repo-files.ts` (+ test), `src/test/fake-supabase.ts`, `src/app/api/repo/[username]/[repo]/commits/route.ts` (+ test) |
| T06 | `src/utils/supabase/functions/projects.ts`, `src/utils/projects.ts`, `src/utils/users.ts`, `src/server/**` (new), `src/middleware.ts`, `src/utils/supabase/middleware.ts`, `src/stores/useAccessStore.ts`, `src/app/invites/**`, `src/components/repo/{CommitDetails,FileExplorer,FileViewer}.tsx` and `src/app/[username]/[repo]/Content.tsx` (only for contents no longer being in the list), and server pages needing their data call swapped (`projects`, `profile`, `profile/[profileId]`, `[username]/[repo]/**`) |
| T07 | `src/app/new-project/**`, `src/app/api/projects/**`, delete `src/components/TextEditor/**` once unused |
| T08 | `src/utils/auth.ts`, `src/app/login/**`, `src/app/create-account/**`, `src/app/forgot-password/**`, `src/app/auth/**`, `src/app/profile/setup/**`, `supabase/migrations/0005_*`, `supabase/tests/3x_*` |
| T15a | `src/lib/collab/**` |

T06 also adds `GET /api/repo/[username]/[repo]/files?path=&commit=` (one file with content), which
the explorer and viewer use to load a file on demand.

`0005` (T08): a trigger on `auth.users` insert creates the `public.users` row (`name` null, avatar
from provider metadata, `provider`), never fails sign-up, and backfills missing rows.

Left for the coordinator after merging: `createProject` in `functions/projects.ts`,
`captureUserDetails` in `utils/users.ts`, playground leftovers in `useCodeEditorStore`.

## Live data

The hosted DB has real rows. Migrations must not fail on them, nor silently change meaning:
- Backfill `project_members.role = 'admin'` for owner rows with a null role, `'read'` otherwise.
- Lowercase usernames. If duplicates remain (usernames, project names per owner, or members),
  `raise exception` listing the rows so the owner can fix them.
- Never run `alter table realtime.messages enable row level security`: it is already on, and the
  statement fails on Supabase and aborts the migration.

## Verification every task must run

`npm test`, `npm run typecheck`, `npm run lint` (no errors), `npm run test:db`, and
`npx next build` with placeholder env (`NEXT_PUBLIC_SUPABASE_URL=https://x.supabase.co`,
`NEXT_PUBLIC_SUPABASE_ANON_KEY=x`,
`RESEND_API_KEY=re_placeholder`). Run test, lint, typecheck and
`test:db` at the same time, then the build: typecheck fails if `next build` is rewriting
`.next/types` meanwhile. Set `PGTEST_PORT` to
your own value so parallel runs don't collide.
