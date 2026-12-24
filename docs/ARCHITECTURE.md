# Architecture

How the app is built, and why. The code and the migrations are the truth; their comments have the details.

## Overview

```
Browser ── pages, /api/** ──────────► Next.js 15 on Vercel ── as the signed-in user ──► Supabase: Postgres
   │                                                                                     ▲   ▲
   ├── live edits, saving drafts (RPCs) ─────────────────────────────────────────────────┘   │
   └── live messages (WebSocket) ──────────► Supabase Realtime ── asks "may they?" ──────────┘
```

- **Postgres decides everything that matters**: who may read or write what, the order of commits, the limits.
  The Next.js server uses the visitor's own session and the public key. There is no service-role key anywhere,
  so a bug in the app can't show someone data that they may not see.
- **Commits, invitations and settings go through route handlers** under `src/app/api`, which take the user
  from the session, never from the request. The browser itself talks to Supabase for signing in, uploading a
  picture, live editing, and looking something up.
- **`supabase/migrations` is the only description of the database.**

## Data model

| Table | What | Written by |
|---|---|---|
| `users` | Profile: `name` (the username, null until chosen), `avatar`, `description`, `links`. `email` can't be read through the API. | a trigger at sign-up; the person |
| `projects` | A repository: `created_by` (the owner), `is_public`, `closed`, `head_commit_id` | `create_project`; admins |
| `project_members` | `role`, `"invitationStatus"`; `user_id` or, for an invited address without an account, `invited_email` | `invite_member`, `respond_to_invite`; admins |
| `commits` | `seq` (1, 2, 3… per project), message, committer, parent | `create_commit` |
| `file_tree` | One row for each path that a commit **changed**: `blob_sha`, or `is_deleted` | `create_commit` |
| `file_changes` | For showing a commit: kind of change, old and new path and blob, lines added and deleted | `create_commit` |
| `blobs` | File contents by SHA-256, once per project | `create_commit` |
| `collab_docs`, `collab_updates`, `collab_editors` | Live drafts, see below | `collab_*` functions |
| `username_redirects`, `reserved_names` | Old usernames; names that can't be taken | a trigger; migrations |
| `limits`, `rate_counters`, `project_storage` | Limits and what is used up | see [Limits](#limits) |

**A repository at a commit** is, for each path, the newest `file_tree` row with a `commit_seq` up to that
commit's, unless it is deleted (`files_at_commit`, `file_at_commit`). A commit costs as much as it changes,
not as much as the repository holds.

Decisions:

- **`seq` is the only order of history.** Times can be equal, or run backwards between servers.
- **Contents are stored once per project, not once for all.** Otherwise one could find out whether a private
  repository elsewhere contains a certain text.
- **Listing files returns no contents**, so opening a big repository stays fast.
- `file_tree.content`, `file_changes.old_content` and `new_content` are from before `blobs`: neither written
  nor read any more, and kept until a later migration drops them. The same goes for `projects.readme`; a
  README is a file.

## Permissions

Roles: `read` < `write` < `admin` < owner (`projects.created_by`). Only accepted members count. A public
repository can be read by everyone, also without an account. A closed one is read-only for everybody until an
admin reopens it.

Three layers, all in the database:

1. **Row-level security** on every table: which rows. It uses `can_read_project`, `can_write_project`,
   `can_admin_project`, all based on `project_role`.
2. **Column privileges**: which columns, which row-level security can't say. This is why `select *` on `users`
   fails, and why an admin can't change who owns a project.
3. **Functions** (`security definer`) for what has to be checked as a whole. History can only be written by
   them, so author, time and parent of a commit can't be forged.

The app's checks (`getRepoAccess`, `src/server/access.ts`, the middleware) give good pages and messages. They
aren't what protects the data.

Rules for functions, checked for all of them by `supabase/tests/90_meta.test.sql` where a query can:

- `security definer set search_path = ''`, with every name written in full.
- The actor is `auth.uid()`, never a parameter.
- Supabase lets everybody call a new function. So revoke from `public, anon, authenticated`, then grant what
  is needed.
- Errors: `errcode = 'PT409'` becomes HTTP status 409, and so on. Never `40001`: PostgREST repeats the call.

**Estimates leak.** The API answers `Prefer: count=planned` with the planner's guess, made from statistics on all
rows, also those that row-level security hides. So no statistics are kept on columns with users' texts
(section 10 of `0009_limits.sql`). A new column of this kind has to be added there;
`supabase/tests/73_estimates.test.sql` fails otherwise.

What outsiders shouldn't learn: a private repository looks like one that doesn't exist (404). Signing in,
resetting a password and inviting by email never reveal whether an address has an account.

### Names

Usernames are lowercase, `^[a-z0-9_-]{3,20}$`; projects `^[A-Za-z0-9._-]{1,100}$`, unique per owner regardless
of case. Triggers enforce this when a name changes, not check constraints, so that rows with older names stay
usable. After renaming, old addresses lead to the new name, and for 90 days nobody else can take the old one,
so links can't be hijacked.

### Invitations

`invite_member` takes a username or an address. An address counts as someone's only when they have confirmed
it. Nobody becomes a member without accepting. The email is sent afterwards; if that fails, the invitation
still stands and shows up under *Invitations*.

## Commits

`create_commit(project, message, parent, tree, changes, docs, force)`:

1. locks the project, so that commits to it queue up;
2. refuses if `parent` isn't the latest commit any more (409 `stale_parent`): nobody overwrites a version that
   they haven't seen;
3. stores new contents and rows, and resolves blob and file ids itself;
4. settles the live drafts of the changed files (below);
5. moves the head, and announces `commit-created` on the repository's channel. If announcing fails, the commit
   still counts.

Limits per commit: 1 MB per file, 4 MB of new content, 500 files and folders. Files are text; there are no
binary files.

In the browser, `src/lib/repo-client.ts` sends commits. If the server says that the parent is outdated, the
editor looks at what changed: when it was only other files, it tries again on top; when it was this file, the
user compares and decides.

## Live editing

Everything about it is in `src/lib/collab`, independent of React, with tests that lose, repeat and reorder
messages.

- **Yjs merges the edits**, so simultaneous typing ends in the same text for everyone, whatever the order of
  messages.
- **The database is the truth; broadcasts only make it fast.** Edits go to the others after about 80 ms and to
  the database after about 1.5 s. A lost message is made up for by the next one, or by a comparison every 30
  s, after reconnecting, and on focus.
- **Uncommitted text survives** closing every window. There is one shared draft per file, not one per person,
  and everybody sees that it has uncommitted changes and by whom.

### Drafts

A draft is a snapshot plus a log of updates numbered 1, 2, 3… (`collab_open`, `collab_push`,
`collab_compact`). Postgres can't merge Yjs updates, so clients do it: when the log has more than 200 entries,
one of them stores a new snapshot.

- **The first one to open a file starts the draft** from the committed text, atomically. Everyone else loads
  that, so the text never appears twice. A start from an outdated version is refused; otherwise a forgotten
  tab could quietly undo a commit.
- **Generations.** Yjs can't go back to an earlier text without confusing those who have the newer one. So a
  draft that is replaced gets a new generation number, never used before for this path. Clients of the old one
  notice, and offer the user their own version to copy or put back.
- **On a commit**, a draft that is saved by it (listed in `docs`) lives on with a new base. Other drafts of
  changed files are reset if they contain nothing new. If they do, the commit is refused (409 `live_edits`),
  unless the user insists (`force`).
- **A draft can be damaged on purpose:** the database can't check what a writer stores. Clients check every
  update before applying it (`isValidUpdate`) and skip bad ones. If the snapshot itself is unreadable, whoever
  may edit can start over from the latest commit (`collab_reset`).
- Lock order: project, then drafts by path. A push locks only its draft, so typing never waits for a commit to
  another file.

### Channels

| Channel | Receive | Send |
|---|---|---|
| `doc:<project>:<SHA-256 of the path>` | who may read | edits and cursors: who may write, unless closed. Presence: signed-in readers |
| `repo:<project>` | who may read | only the database. Presence: signed-in readers |

- All are private: policies on `realtime.messages` ask the functions above. **"Allow public access to
  channels" has to be off in the Realtime settings**; that can't be set by a migration.
- Supabase remembers the answer until the access token is renewed, up to an hour. So someone who has been
  removed may keep watching an open file for that long. They can't save, since every write is checked.
- What others send isn't trusted: updates are checked before they are applied, cursor colours are computed
  from the user's id, and names of committers come from the database.
- Supabase counts a message once per receiver. The more people are in a file, the less often each sends, so a
  file stays under about 80 a second (Free allows 100 for the whole project). Cursors travel as broadcasts,
  because presence allows only 5 calls in 30 s.

## Limits

All are rows of `public.limits` (migration `0009`) and can be changed there without a release: how often one
person can invite, commit, create projects, rename themselves and edit live, and how much a project and an
owner can store. Errors: 429 for too often, 413 for too much.

- They are in the database because the browser can call the functions directly, so a limit in a route handler
  would be easy to avoid.
- Whoever is over a limit can still read and delete. Stored space counts the history too, about 0.5 KB for each
  changed file.
- Invitations are limited per person, project and address, since they send email to strangers.
- The defaults fit Supabase's Pro plan. For Free, run `scripts/limits-free-plan.sql`.

## Code

| | |
|---|---|
| `src/app` | Pages and route handlers. `[username]/[repo]/edit` is the editor. |
| `src/server` | Reading data for pages. Functions take an `OpenRepo`, so access has been checked before. |
| `src/utils/supabase` | Session handling, which routes need signing in (`route-access.ts`), and files and commits (`repo-files.ts`) |
| `src/lib/collab` | Live editing |
| `src/components/repo` | File list, viewer, history, diffs |
| `src/emails` | The invitation email |
| `supabase/migrations`, `supabase/tests` | The database and its tests |
| `scripts/local-stack` | A stand-in for Supabase on this machine, for development and end-to-end tests |
| `scripts/upgrade-test` | Rehearsal of upgrading an old database |
| `e2e` | End-to-end tests |

## Known gaps

- Deleting an account in the Supabase dashboard deletes the repositories that it owns, for all members. The
  app has no "delete account" yet.
- No branches, pull requests, issues, binary files or running of code.
- Monaco is loaded from a CDN (`cdn.jsdelivr.net`), so there is no strict content security policy.
- Accepted: a pending invitation stays valid until an admin cancels it, even if the same person joined by
  username and was removed again. Cancelling it automatically would tell admins whose address it is.
- Accepted: a few accounts together can use up the daily invitations by email to one address.
- Accepted: someone who was removed can go on watching a live channel that they have open until their access
  token expires (an hour). They can't send, and can't read the database.
- Accepted: a writer who changes text while compacting a draft isn't listed among its editors.
- The local stack imitates Supabase's Realtime and Storage. Nothing automatic tests the real ones.
