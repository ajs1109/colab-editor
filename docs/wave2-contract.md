# Wave 2 contract

> **Historical.** This was the working agreement while version 1.0 was built, in December 2026. What is true now is in
> [ARCHITECTURE.md](ARCHITECTURE.md), the migrations and the code. It is kept because comments in migrations, which don't
> change once released, refer to it, and for the exact guarantees of the live draft functions ("Live drafts").

Shared interface for Waves 2 and 3. The rules in `wave1-contract.md` still apply (SQL function
rules, permissions, names, live-data safety, verification, no edits to `package.json`).
Where this file and `ROADMAP.md` disagree, this file wins. If you need to deviate, do the rest
and report it.

## Batches

- **A (parallel):** T26, T09+T10, T11+T12, T13+T14, T18a.
- **B (after A is merged):** T15b+T16; then T17, T28, T30, T19 and the end-to-end tests.

## Migrations (each wraps nothing in begin/commit; idempotent)

| File | Task | DB tests |
|---|---|---|
| `0006_storage.sql` | T14 | `6x_*` |
| `0007_collab.sql` | T26 | `4x_*` |
| `0008_invites.sql` | T12 | `5x_*` |
| `0009_limits.sql` | T28 | `7x_*` |

A migration may only `create or replace`/drop objects of its own or those named here. Anything
that revokes table grants must not undo another migration's; `90_meta` must stay green.

## Ownership in batch A

| Task | Owns |
|---|---|
| T26 | `0007_*`, `supabase/tests/4x_*`, `src/utils/supabase/repo-files.ts` (+ test, `src/test/fake-supabase.ts`), `src/app/api/repo/[username]/[repo]/commits/route.ts` (+ test), `src/lib/repo-client.ts` |
| T09+T10 | `src/app/[username]/[repo]/{page,Content,repoLayout}.tsx`, `commits/**`, `commit/**`, `tree/**`, `src/components/repo/**`, `src/server/commits.ts`, `src/components/date-range-picker.tsx`, `src/components/magicui/code-comparison.tsx` |
| T11+T12 | `src/app/[username]/[repo]/settings/**`, `src/app/api/repo/[username]/[repo]/route.ts`, `…/members/**`, `src/app/api/invites/**`, `src/app/invites/**`, `src/emails/**`, `src/server/members.ts`, `src/components/{Header,UserMenu}.tsx`, `0008_*`, `supabase/tests/5x_*` |
| T13+T14 | `src/app/projects/**`, `src/app/profile/**`, `src/app/u/**`, `src/app/api/profile/**`, `src/stores/{useAccessStore,userStore}.ts`, `src/hooks/useProjectAccess.ts`, `src/utils/{projects,users}.ts`, `src/server/{projects,users,access}.ts`, `src/components/{Avatar,ProfilePhotoUploader}.tsx`, `src/constants/**`, `0006_*`, `supabase/tests/6x_*` |
| T18a | `scripts/local-stack/**`, `e2e/**`, `playwright.config.ts` |
| Coordinator | `package.json`, lockfile, `auth_stub.sql`, `db-test.sh`, `docs/**`, `src/utils/supabase/route-access.ts`, `src/stores/useCodeEditorStore.ts` |

`/u/[username]`, repo pages and `/api/repo/*/*/files` are open to signed-out visitors in the middleware.
Any other route needing that: tell the coordinator.

## Shared behaviour

- User-visible links to a person go to `/u/<username>`; to a repository, `/<owner>/<name>` with
  the **owner's** name. Encode every segment.
- Every write goes through a route handler or server action that takes the user from the session.
- **Closed repositories are read-only** (like GitHub's archive): commits and live edits are
  refused with PT403 'project is closed', and the UI shows a "Closed" badge and hides edit
  controls. Reopening restores everything. T26 enforces it in SQL; T09 shows it.
- `project_role` etc. are unchanged by closing; settings stay available to admins.
- All new UI works in both themes, on a phone-width screen, and by keyboard; dialogs and errors
  are announced to screen readers. Empty, loading and error states are designed, not left blank.

## HTTP API

| Method and path | Task | Body → result |
|---|---|---|
| `PATCH /api/repo/[u]/[r]` | T11 | any of `{ name, description, isPublic, closed }` (admin) → `{ url }`; 409 on a duplicate name |
| `DELETE /api/repo/[u]/[r]` | T11 | `{ confirm: "<name>" }` (owner) → `{ ok }` |
| `POST /api/repo/[u]/[r]/members` | T12 | `{ username }` or `{ email }`, plus `role` (admin) → 201; same answer whether or not an email has an account |
| `PATCH` / `DELETE /api/repo/[u]/[r]/members/[id]` | T12 | `{ role }` / remove; `id` is the `project_members.id`, also for pending invitations. Members may delete their own (leave). |
| `POST /api/invites/[id]` | T12 | `{ accept }` |
| `PATCH /api/profile` | T14 | any of `{ name, description, links, avatar }` |
| `POST /api/repo/[u]/[r]/commits` | T26 | gains `docs`, `force`; see below |

T13's dashboard uses the T11 endpoints for close, reopen and delete.

## Invitations (T12, `0008_invites.sql`)

- `project_members` gains `invited_email text`, `invited_by uuid`; `user_id` is null while an
  email invitation is unclaimed. Unique `(project_id, lower(invited_email))`; one of user or
  email is always set for new rows.
- Emails are personal data: `invited_email` and `invited_by` are **not** selectable; the select
  policy narrows to accepted rows for readers, own row, and everything for admins.
- Direct `insert` is revoked, and `update` shrinks to `(role, updated_at)`. RPCs (definer):
  - `invite_member(p_project_id, p_username, p_email, p_role) returns uuid` — admin only; PT404
    unknown username, PT409 already a member or invited, PT400 inviting the owner. Re-inviting
    someone who declined is allowed. An email never reveals whether it has an account.
  - `project_invitations(p_project_id)` — admin only: pending rows with username or email, role, dates.
  - `my_invitations()` — the caller's pending ones, by user id or by **verified** email
    (`auth.users.email_confirmed_at is not null`), with project, owner and inviter names, even
    though the project itself isn't readable yet.
  - `respond_to_invite(p_project_id, p_accept)` — replaced: also claims an email invitation under
    the same verified-email rule.
- Email is sent with Resend after the RPC succeeds; its failure doesn't undo the invitation but is
  reported in the response. Env: `RESEND_API_KEY`, `INVITE_FROM_EMAIL`, `NEXT_PUBLIC_SITE_URL`; without
  them, inviting still works in the app and the UI says no email was sent. The email
  contains no text written by users except repo and user names.

## Usernames, profiles, avatars (T14, `0006_storage.sql`)

- Bucket `avatars`: public read; 2 MB; png, jpeg, webp. Path `<user_id>/<random>.<ext>`; users
  write only inside their own folder. The old file is removed after a change.
- `users.avatar` set through the API must be a file in the user's own folder of that bucket, or null.
- Links: at most 10, `http(s)` only, label ≤ 50 characters.
- `username_redirects(old_name primary key, user_id, created_at)`, filled by a trigger when a name changes.
  `/old/repo` and `/u/old` redirect to the current name. An old name can't be taken by someone
  else for 90 days (PT409), so links can't be hijacked; its former owner may take it back.
- The rename dialog warns that repository URLs change.

## Live drafts (T26, `0007_collab.sql`)

One draft per `(project_id, path)`. Binary values travel as base64 text. `CollabStore` in
`src/lib/collab/store.ts` documents what the client expects; `MemoryCollabServer` is the reference.

```sql
public.collab_open(p_project_id uuid, p_path text, p_seed text, p_seed_blob_sha text,
                   p_since_generation integer, p_since_seq bigint) returns jsonb
  -- null | { generation, snapshot|null, updates: [base64…], seq, logLength, baseBlobSha, dirty }
public.collab_push(p_project_id uuid, p_path text, p_generation integer, p_update text) returns jsonb  -- { seq, logLength }
public.collab_compact(p_project_id uuid, p_path text, p_generation integer, p_snapshot text, p_through_seq bigint) returns void
public.collab_reset(p_project_id uuid, p_path text, p_generation integer) returns void  -- ends an unreadable draft
public.collab_drafts(p_project_id uuid) returns table (path text, updated_at timestamptz, editors jsonb)
  -- files with uncommitted live edits, and who made them (id, name, avatar)
```

What the client relies on:
1. **First seed wins, atomically**; repeating a call is safe. A null seed never creates a draft.
2. A seed is accepted only if `p_seed_blob_sha` is the file's blob at the current head; otherwise
   PT409 'seed is out of date'. Without this, a stale tab could quietly revert a commit.
3. **A generation number is never reused for a path**: rows are reset, not deleted, on
   rename/delete/commit.
4. `seq` is 1, 2, 3… per generation without gaps, assigned under a lock on the draft row. An
   identity column is not safe: a lower number can become visible after a higher one.
5. `open` reads one consistent state. `snapshot` is null only if the caller's generation matches and
   its `since` is at or past the snapshot.
6. `push` checks generation and write access under that lock, stores bytes unchanged, tolerates
   duplicates, accepts up to 2 MB decoded.
7. `compact` takes the same lock and check, ignores `p_through_seq` at or below the current snapshot's or
   above `seq`, and deletes only entries up to it.
8. A stale generation raises PT409 'stale generation' with `detail` = the current generation. Opening
   needs read access; seeding, pushing and compacting need write access and an open project.

`create_commit` gains `p_docs jsonb default null` (`[{path, generation, seq}]`: the drafts this commit
saves, and how much of each) and `p_force boolean default false`. Drop the old signature.
- Lock order: project row, then drafts by path. Push only locks its draft.
- For each **changed path**: a draft listed in `p_docs` keeps its generation, gets the new base blob, and
  is dirty only if newer entries exist. An unlisted draft: if clean, reset; if dirty, PT409
  'file has unsaved live edits' with the paths in `detail`, unless `p_force`, which resets it.
- Folder renames and deletes apply this to every affected file. A listed stale generation → PT409.
- `POST …/commits` accepts `docs` and `force`, and adds `code: 'stale_parent' | 'live_edits' |
  'stale_generation'` (plus `paths`) to 409 bodies. `commitChanges` throws a typed `CommitError` with them,
  and takes an options object `{ baseCommitId, docs, force }`.

### Channels

| Topic | Who may receive | Who may send |
|---|---|---|
| `doc:<project_id>:<sha256 hex of path>` | readers, including signed-out ones of public repos | broadcast: writers of an open project; presence: signed-in readers |
| `repo:<project_id>` | readers | broadcast: only the database; presence: signed-in readers |

- Policies on `realtime.messages`; a malformed topic is denied, not an error. Private channels only.
- `create_commit` sends `commit-created` on the repo topic:
  `{ commitId, seq, committer: {id, name}, paths, drafts: [{path, generation, baseBlobSha}] }`. If sending
  fails, the commit still succeeds.

## Local stack (T18a)

`scripts/local-stack` runs a stand-in for Supabase with no Docker: local Postgres with our migrations,
real PostgREST, auth (the real GoTrue if practical), and a small gateway serving
`/rest/v1`, `/auth/v1`, `/storage/v1` and `/realtime/v1/websocket`, so the unmodified
app and supabase-js can run against it. The realtime part must enforce the policies on
`realtime.messages` by evaluating them in Postgres as the connecting user, and deliver `realtime.send`.
It is for tests only and must refuse to run against a non-local database.
