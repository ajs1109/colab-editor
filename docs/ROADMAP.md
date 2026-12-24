# Colab Editor — Roadmap to v1.0

> **Historical.** The plan for version 1.0, from December 2026, with the decisions taken on the way. Dates, file names
> and task states aren't kept up to date. What is true now: [ARCHITECTURE.md](ARCHITECTURE.md), including known gaps. Releasing:
> [LAUNCH.md](LAUNCH.md). Ideas for later are under "Stretch".

> Single source of truth for finishing the project. Every task below is written so a
> subagent can pick it up alone: it lists the files it owns, its dependencies and its
> acceptance criteria. **Agents must stay inside their "Owns" list** so parallel work
> doesn't conflict; anything else goes in a note on the task.

## 1. Goal

Ship **Colab Editor v1.0**: a GitHub-style code hosting app where people sign in, create
repositories, browse and edit files in a VS Code-style editor **together in real time**,
and every change is preserved as a commit they can browse later.

### Definition of done (v1.0)

A new user can, on the deployed site, with no manual DB edits:

1. Sign up (email, GitHub or Google), pick a username, and upload an avatar.
2. Create a public or private repository that starts with a `README.md`.
3. Create, rename, move and delete files and folders; every action is a commit.
4. Open a file with a teammate and see each other's edits and cursors live; save with a
   commit message; never silently overwrite someone else's commit.
5. Browse commit history (paginated, filterable), view a commit's diff, and browse the
   repository as it was at any commit.
6. Invite collaborators by username or email, set roles (read / write / admin), remove
   them; invitees accept from an email link.
7. Manage the repo in Settings: rename, description, visibility, close/reopen, delete.
8. View public repositories without signing in.
9. Every table is protected by RLS; no secrets in the repo; the server never trusts a
   client-supplied user id.
10. CI runs lint, typecheck, unit tests, DB policy tests and a build on every PR.

### Out of scope for v1.0 (explicitly cut)

Branches, pull requests, issues, built-in terminal, "time-travel debugging" (the landing
page claims these; T19 removes the claims). The leftover task-board code (tasks,
labels, statuses, priorities, sizes, activities, comments) is deleted, not finished.

---

## 2. Target design

> Revised Dec 24, 2026 after an architecture review. For Wave 1 details (permissions, RPC
> signatures, names, limits) `docs/wave1-contract.md` is authoritative; for Waves 2 and 3,
> `docs/wave2-contract.md`.

### 2.1 Frontend (Next.js 15 App Router)

| Route | Purpose | Access |
|---|---|---|
| `/` | Landing | public |
| `/login`, `/create-account`, `/forgot-password`, `/auth/*` | Auth | public |
| `/profile/setup` | Choose username (forced once) | signed in |
| `/profile` | Edit own profile + avatar | signed in |
| `/u/[username]` | Public profile + public repos | public |
| `/projects` | Dashboard: my repos + repos I'm a member of | signed in |
| `/new-project` | Create repo | signed in |
| `/invites/[projectId]` | Accept / decline invite | signed in |
| `/[username]/[repo]` | Code tab: file tree + README render | public repo or member |
| `/[username]/[repo]/tree/[commit]/[[...path]]` | Browse at a commit | same |
| `/[username]/[repo]/edit/[...path]` | Collaborative editor (multi-file sidebar) | writer (read-only for readers) |
| `/[username]/[repo]/commits` | History: pagination, committer + date filters | same |
| `/[username]/[repo]/commit/[id]` | Commit diff | same |
| `/[username]/[repo]/settings` | General + Members + Danger zone | admin (danger zone: owner) |

Rules:
- **Server components read with the cookie-based server client** (`@/utils/supabase/server`).
  The browser client (`@/lib/apiClient`) is only for Realtime and client-side auth calls.
- **All writes go through route handlers** under `/api/**` (never direct table writes
  from the browser, never `"use server"` modules that take a user id as an argument).
- Never send `users.email` of other users to the client; select explicit columns.

### 2.2 Backend

- `src/utils/supabase/repo-files.ts` — versioned file model (exists).
- `src/server/` (new) — one module per domain: `projects.ts`, `members.ts`, `users.ts`,
  `access.ts` (`getRepoAccess`, role checks). Server-only (`import 'server-only'`).
- Route handlers (all return JSON `{ error }` with proper status; 401 not redirect):

| Method & path | Does |
|---|---|
| `POST /api/projects` | Create repo + owner membership + initial commit with README.md (atomic, via RPC) |
| `PATCH /api/repo/[u]/[r]` | Rename / description / visibility / close / reopen (admin) |
| `DELETE /api/repo/[u]/[r]` | Delete (owner) |
| `POST /api/repo/[u]/[r]/commits` | Commit changes; body gains `baseCommitId` for conflict detection (exists) |
| `GET /api/repo/[u]/[r]/files?path=&commit=` | One file with content (T06); without `path`, the file list |
| `POST /api/repo/[u]/[r]/members` | Invite by username or email (admin); sends email |
| `PATCH/DELETE /api/repo/[u]/[r]/members/[userId]` | Change role / remove (admin) |
| `POST /api/invites/[projectId]` | Accept or decline (invitee) |
| `PATCH /api/profile` | Update profile; username change validated + unique |

### 2.3 Database (Postgres / Supabase)

Migrations live in `supabase/migrations/` and are the **only** schema source.
`src/supabase/definitions.sql` and `schema*.json/md` are deleted once 0000 exists.

```
users            id (=auth.users.id) PK, name UNIQUE (^[a-z0-9_-]{3,20}$, not reserved), email
                 (never readable through the API), avatar, description, links, provider
projects         id PK, name, description, is_public, closed, created_by → users,
                 head_commit_id → commits      UNIQUE (created_by, lower(name))
project_members  id PK, project_id, user_id NULL, invited_email NULL (T12), role
                 ('read'|'write'|'admin'), "invitationStatus" ('invited'|'accepted'|'declined'),
                 invited_by (T12), invited_at, joined_at   UNIQUE (project_id, user_id)
commits          id, project_id, seq (1,2,3… per project), message, committer_id,
                 parent_commit_id, committed_at            UNIQUE (project_id, seq)
file_tree        id, project_id, commit_id, commit_seq, path, name, type, blob_sha, size,
                 extension, mime_type, is_deleted          UNIQUE (path, commit_id)
file_changes     id, commit_id, file_id, change_type, old/new path, old/new blob_sha,
                 additions, deletions
blobs            (project_id, sha256) PK, size, content    -- each distinct text stored once
collab_docs      one shared draft per open file: generation, base commit/blob, snapshot, dirty (T26)
collab_updates   append-only log of live edits since the snapshot (T26)
```

- **History is written only by `security definer` RPCs** (`create_project`, `create_commit`), so
  author, time and parent cannot be forged. `create_commit` locks the project row and rejects a
  stale parent with 409.
- Column privileges stop admins changing `created_by`, invitees changing their role, and anyone
  reading other people's email.
- `files_at_commit` returns names only; `file_at_commit` returns one file's content.

### 2.4 Storage

| Bucket | Visibility | Path | Limits | Policies |
|---|---|---|---|---|
| `avatars` | public read | `{user_id}/avatar.{png,jpg,webp}` (upsert, one file) | 2 MB; png/jpeg/webp only (no SVG) | insert/update/delete only where first path segment = `auth.uid()` |
| `repo-files` *(stretch, T19)* | private | `{project_id}/{commit_id}/{path}` | 10 MB | read if `can_read_project`, write via API only |

### 2.5 Realtime

- **Postgres is the source of truth for unsaved work**; Supabase broadcast only carries it live.
  A Yjs doc per file survives everyone leaving (T26).
- Private channels `doc:<project_id>:<doc_id>` and `repo:<project_id>`, authorised by policies on
  `realtime.messages` using `can_read_project` / `can_write_project`. The owner must turn off
  "Allow public access" in the Realtime settings, or the policies are not enforced.
- Cursors go over broadcast (awareness, throttled). Presence only lists who is here: Supabase
  allows 5 presence calls per client per 30 s.
- Updates are batched. Free allows 100 messages/s for the whole project, counting every delivery.
- `create_commit` announces `commit-created` on `repo:<id>` from the database.
- Access is cached until the JWT refreshes, so a removed member may keep watching for up to an
  hour. They cannot save: every write is checked. Keep JWT expiry at one hour or less.

### 2.6 Verification without the hosted Supabase

Agents cannot reach the hosted project. T00 sets up:
- **DB tests:** local Postgres 16 (installed in the dev container) + a stub `auth` schema
  (`auth.uid()` reading a session GUC, `anon`/`authenticated` roles) → run every
  migration, then pgTAP-style SQL assertions for each RLS policy and RPC.
- **Unit tests:** Vitest for `src/utils`, `src/server`, route handler validation.
- **E2E (later, T23):** Playwright against `supabase start` where Docker is available
  (CI), skipped locally if not.

The repo owner applies migrations to the hosted project and does the final click-through.

---

## 3. Timeline

Re-planned on **Dec 24, 2026** after the architecture review. Estimates assume subagents working
in parallel and the owner reviewing/merging and applying migrations **once a working day**;
that loop, not coding, is the bottleneck. Holiday days are not counted.

| Wave | Calendar | Content | Exit criteria |
|---|---|---|---|
| 0 | **Done** | T00 test harness, T02 CI, T03 dead-code purge | Tests + CI in place |
| Pre | **Done** (Dec 24) | T24 dependencies, contract, test stubs | All checks green |
| 1 | **Done** (Dec 24) | A: T04, T07, T08, T15a. B: T05, T06 | Permissions tested, incl. forgery and escalation; creating a repo works end to end; 3-client editing test converges |
| 2 | Jan 4 – Jan 8 | T09–T14, T26, T15b | Definition of done items 1–3, 5–8; private live channels |
| 3 | Jan 11 – Jan 15 | T16, T17 (reduced), T28, T29, T30 | Item 4 |
| 4 | Jan 18 – Jan 22 | T18 + T31 E2E, staging soak with two real people, T19, T20 | Item 10; v1.0 tagged |

**Target: v1.0 on Friday, Jan 22, 2027.** Realistic range Jan 20 – Jan 29.

Decisions taken (Dec 24): drop task-board tables in a separate migration; usernames changeable
with validation and a warning; Yjs for live editing; delete the code playground; store file
contents once per project; v1.0 moves from Jan 15 to Jan 22 so private repos don't ship with
open live channels.

### Needed from the owner

- Merge and deploy the Next.js security PR.
- T01: revoke the leaked keys.
- Before applying 0002 or later: a schema-only dump of the live database, and a staging project.
- Before launch: Supabase Free or Pro (Free has no automatic backups); whether deleting an
  account is blocked while it owns repos (recommended).

---

## 4. Tasks (in priority order)

Size: **S** ≤ 2h agent time, **M** half day, **L** full day. "Owns" = files the task may
modify. Tasks in the same wave with disjoint "Owns" can run in parallel.

### Wave 0 — Unblock & secure (P0)

**T01 · Rotate leaked secrets** · S · *owner (human)* + agent
- Human: revoke both Resend keys (one was in `.env`, another hardcoded in
  `src/utils/emails/index.ts:3`), the `SUPABASE_ACCESS_TOKEN`; check the Supabase anon key
  is the only key ever exposed. Optionally purge history with `git filter-repo`.
- Agent: delete the hardcoded key (file is dead — removed in T03).
- Done when: no `re_` / `sbp_` / JWT literals in the tree (`git grep`), keys rotated.

**T00 · Test harness** · M · Owns: `package.json` (devDeps, scripts), `vitest.config.ts`,
`supabase/tests/**`, `scripts/db-test.sh`
- Vitest + first tests (port the existing `repo-files` scenario test).
- `scripts/db-test.sh`: starts a throwaway local Postgres 16 cluster, loads
  `supabase/tests/auth_stub.sql`, applies all migrations, runs `supabase/tests/*.sql`.
- Scripts: `test`, `test:db`, `typecheck` (`tsc --noEmit`).
- Done when: `npm test` and `npm run test:db` pass locally.

**T02 · CI** · S · Owns: `.github/workflows/ci.yml` · after T00
- Node 22: `npm ci`, lint, typecheck, `npm test`, `npm run test:db`, `next build`
  (with dummy public env vars).

**T03 · Dead-code & dependency purge** · M · Owns: only files listed as dead in the audit
(`docs/ROADMAP.md` §5)
- Delete dead files/exports, task-board code, `mock-data.ts`, unused shadcn components,
  `src/utils/emails/index.ts`, `src/types/database.ts`, `api-response.ts`, `diff.ts`,
  `lib/apiClient.ts` `AuthService`/`PermissionService`; uninstall `@dnd-kit/*`,
  `recharts`, `vaul`, `tiptap@0.15`, `npm`, move `supabase` to devDependencies.
- Done when: build + typecheck green, no import of deleted files.

### Wave 1 — Data foundation (P0)

> Wave 1 tasks below are summaries. Scope, ownership and interfaces: `docs/wave1-contract.md`.

**T04 · Schema baseline & RLS migration** · L · Owns: `supabase/migrations/0000_*.sql`,
`0002_constraints_rls.sql`, `supabase/tests/1x_*`, delete `src/supabase/**` · after T00
- `0000_baseline.sql`: `create table if not exists` for users, projects (incl.
  `is_public`), project_members — matching the live DB as implied by code.
- `0002_constraints_rls.sql`: constraints from §2.3, head pointer and `seq`, name rules,
  helper functions, column privileges, all policies; drop task-board
  tables (guarded, separate migration `0003_drop_taskboard.sql` so the owner can skip it).
- Tests: anon can read public repo files but not private; non-member can't insert
  commits; writer can; nobody can update/delete history; users can't edit others' rows.

**T05 · Atomic RPCs & deduplicated contents** · L · Owns: `supabase/migrations/0004_rpcs.sql`,
`src/utils/supabase/repo-files.ts`, tests · after T04
- `blobs`, `create_project`, `create_commit` (locks the head → 409 on conflict),
  `files_at_commit`, `file_at_commit`, size and path limits. Switch `repo-files.ts` to call them (same exports).

**T06 · Lock down server code** · M · Owns: `src/utils/supabase/functions/**`,
`src/utils/projects.ts`, `src/utils/users.ts`, `src/server/**`, `src/middleware.ts`,
`src/utils/supabase/middleware.ts`
- Move reads into `src/server/*` (server client, explicit columns, no emails); remove
  `"use server"` from modules taking user ids; `getCommits`/`getCommit` check access first.
- Middleware: `/api/*` → 401 JSON instead of redirect; public repo routes allowed for
  anon (actual protection is RLS + `getRepoAccess`); `safeRedirectPath` for `?next`;
  drop per-request `console.log`.

**T07 · Project creation** · M · Owns: `src/app/new-project/**`, `src/app/api/projects/**`
· after T05
- Fix always-fails validation (`NewProjectForm.tsx:152`), uniqueness check
  (`created_by`), redirect to `/${username}/${name}`.
- Replace Tiptap README field with a Markdown textarea + preview; README becomes a real
  `README.md` via `create_project` RPC. Remove fake Kanban templates.

**T08 · Auth & user fixes** · M · Owns: `src/utils/auth.ts`, `src/app/login/**`,
`src/app/create-account/**`, `src/app/forgot-password/**`, `src/app/auth/**`
- Remove email-enumeration pre-checks and the impossible `admin.deleteUser`; fix inverted
  `identities` check; add the `auth.users` insert trigger (`0005`) and rely on it instead of `captureUserDetails`.

### Wave 2 — Product surface (P1)

**T09 · Repo page & header** · M · Owns: `src/app/[username]/[repo]/page.tsx`,
`Content.tsx`, `repoLayout.tsx`, `src/components/repo/RepoHeader.tsx`,
`src/components/repo/MarkdownView.tsx` (new)
- Render `README.md` below the file list (react-markdown + remark-gfm, no raw HTML).
- Header: real current user, correct "created by", member avatars → `/u/[name]`, tabs =
  Code / Commits / Settings (admin); correct active tab.

**T10 · Commit history & browse-at-commit** · M · Owns: `src/app/[username]/[repo]/commits/**`,
`commit/**`, `tree/**` (new), `src/components/repo/CommitHistory.tsx`,
`CommitDetails.tsx`, `FileChanges.tsx`, `src/components/date-range-picker.tsx`
- Pagination UI; committer filter as a URL param applied server-side (date filter cut); committer
  links; "Browse files at this commit" route reusing `FileExplorer` read-only.

**T11 · Repo settings** · M · Owns: `src/app/[username]/[repo]/settings/**` (General,
Danger zone), `src/app/api/repo/[username]/[repo]/route.ts` · after T06
- Rename (redirect to new URL), description, visibility, close/reopen, delete (type name
  to confirm, owner only).

**T12 · Members & invitations** · L · Owns: `settings/members/**`,
`src/app/api/repo/[username]/[repo]/members/**`, `src/app/api/invites/**`,
`src/app/invites/**`, `src/emails/**`, delete `src/app/api/invite-user/**` · after T04
- Invite by username (in-app) or email (pending row with `invited_email`, bound to the
  user on sign-up/accept); role select; remove; accept/decline page redirects to repo.
- Email: Resend via env key, link built from `NEXT_PUBLIC_SITE_URL`, from-address env var.
- Replace task-board permission map in `useAccessStore` with read/write/admin/owner.

**T13 · Projects dashboard** · M · Owns: `src/app/projects/**`, `src/stores/**`,
`src/hooks/useProjectAccess.ts`
- Server client data; "Owned" / "Shared with me" tabs; links use owner name; null-safe
  search; actions call T11 APIs; delete only for owner; fix "Loading…" store dependency.

**T14 · Profile, username & avatars** · M · Owns: `src/app/profile/**`, `src/app/u/**`
(new), `src/components/ProfilePhotoUploader.tsx`, `src/app/api/profile/**`,
`supabase/migrations/0006_storage.sql`
- `avatars` bucket + policies (§2.4); uploader for every provider; username change via
  API with validation + uniqueness (warn that repo URLs change); fix links-editing bug
  and null-name crash; public profile at `/u/[username]` without email.

### Wave 3 — Collaboration quality (P1/P2)

**T15 · CRDT collaboration (Yjs)** · L · split in two
- **T15a** (Wave 1, no database) · Owns `src/lib/collab/**`: transport interface with an in-memory
  fake, sync protocol, Monaco binding, property tests. See the contract.
- **T15b** (Wave 2, after T26) · Owns `src/hooks/useCollaboration.ts`, `EditPage.tsx`:
  `SupabaseTransport` on private channels, wired into the edit page.

**T26 · Durable drafts & private channels** · L · Wave 2 · Owns: `supabase/migrations/0007_collab.sql`,
`supabase/tests/4x_*`
- `collab_docs`, `collab_updates`; RPCs `collab_open` (first seed wins), `collab_push` (rejects a
  stale generation), `collab_compact`; policies on `realtime.messages`; `create_commit` gains
  `p_docs`, and a commit that would overwrite someone's unsaved live edits returns 409.

**T16 · Conflict-safe saves** · M · Owns: commit route, `repo-client.ts`, edit page · after T15b, T26
- "Unsaved" is shared state: the doc's hash differs from its base. Banner: "Uncommitted changes
  by A and B". No auto-commit.
- 409 → diff against upstream, then recommit on the new head or discard. Rename or delete of an
  open file is handled. Commits record co-authors.

**T17 · Multi-file editor layout** · M · Owns: `src/app/[username]/[repo]/edit/**` · after T16
- File tree sidebar; create/rename from it. Tabs are optional and don't block release.

**T28 · Rate limits** · M · Owns: `supabase/migrations/0009_limits.sql`, `supabase/tests/7x_*`
- Postgres-based `check_rate` → PT429 on repo creation, commits and invites (invite email is the
  spam risk). Includes clean-up of old rows. Live-edit limits only if the soak shows a need.

**T29 · Operations** · M · owner + agent
- Must: nightly backup (or Supabase Pro), migrations through `supabase db push` instead of pasting
  SQL (first confirm with `supabase migration list` that it accepts `0002_…` names), staging
  project, live schema dump as a second pass in `db-test.sh`, custom SMTP for auth email.
- Should: error tracking (check compatibility first), self-hosted Monaco and a CSP.

**T30 · Product gaps** · 3 × S · Should
- Go to file (Ctrl/Cmd+P), download as zip, "editing now" on the repo page, Monaco diff on commit
  pages, redirects from old usernames.

### Wave 4 — Ship (P2)

**T18 · E2E tests** · L · Owns: `e2e/**`, `playwright.config.ts`, CI job
- Sign up → create repo → add file → edit with two browsers → commit → history → invite.

**T19 · Landing, metadata & polish** · S · Owns: `src/app/Landing.tsx`, `src/app/layout.tsx`,
`src/components/Header.tsx`, `src/components/ThemeToggle.tsx`, `public/**`
- Real screenshots (both themes), honest feature list, metadata, `resolvedTheme` toggle,
  no blank flash while loading, 404/error pages.

**T20 · Docs & release** · S · Owns: `README.md`, `docs/**`
- Setup (migrations order, buckets, OAuth), architecture, contributing; tag v1.0.

**T31 · Real-service tests** · M · with T18
- CI job: `supabase start`, two browsers typing at once, reload, commit. The only automated check
  of the real Supabase transport. Plus a `files_at_commit` speed budget on a large repo.

### Stretch (after v1.0)

- **T21 · Code runner** — a rate-limited server-side "Run" in the editor.
- **T22 · Binary files** — `repo-files` bucket, upload/download images in the explorer,
  `file_tree.storage_path`.
- **T23 · Performance** — paginate file tree for big repos, cache `files_at_commit`.

---

## 5. Audit reference (Oct 14, 2026)

Known defects that tasks above fix, with locations, so agents don't re-discover them:

- New project never created: `NewProjectForm.tsx:152-156` (validation object always
  truthy), uniqueness query uses non-existent `user_id` (`:83`), redirect to missing
  `/projects/[id]` (`:194`); `createProject` trusts client `userId`, inserts owner
  membership without role, throws wrong variable (`functions/projects.ts:8-46`).
- Hardcoded Resend key: `src/utils/emails/index.ts:3`.
- `/api/invite-user` is an open email relay with attacker-controlled link host.
- No RLS policies anywhere; `projects.is_public` missing from `definitions.sql`.
- Server components using the browser client: `projects/page.tsx`, `profile/page.tsx`,
  `profile/[profileId]/page.tsx`. Other users' emails sent to the client
  (`users.ts:28`, `functions/projects.ts:284`).
- Username editable without validation/uniqueness (`ProfileForm.tsx:150`,
  `AccountDetails.tsx:99`); `AccountDetails.tsx:77` overwrites all links.
- Repo header: everyone sees "Created by you" (`repoLayout.tsx:39`); Security/Settings
  tabs 404; README never rendered; commit filters decorative; no pagination UI.
- Project links use viewer's name instead of owner's (`ProjectItem.tsx:37`).
- Middleware blocks anonymous viewing of public repos; `/api/*` redirects instead of 401.
- Landing light-mode screenshot path broken (`Landing.tsx:133-136`); unimplemented
  feature claims.
- Dead files: custom-field/label UI, `StackedAvaters`, `UserCard`, `UserProvider`,
  `repo/CodeViewer`, `repo/ReadmeViewer`, `app/components/{Header,UserAvatar,MarkdownViewer}`,
  `ui/{chart,drawer,sheet,checkbox,tree-view}`, `hooks/{useCopyToClipboard,useDebounce,useModalDialog}`,
  `lib/helpers.ts`, `utils/{activities,array-utils,date}.ts`, `utils/supabase/functions/index.ts`,
  `utils/emails/index.ts`, `constants/{default-options,colors,file-viewer-themes}.ts`,
  `types/{database,diff,api-response}.ts`, `new-project/ProjectTemplate*.tsx`, `mock-data.ts`.
  (`components/TextEditor/**` is live until T07 replaces it.)
- No tests, no CI.
