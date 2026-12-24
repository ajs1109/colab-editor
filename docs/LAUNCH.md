# Taking the live site to this version

This is a checklist for the owner of the site. You need the dashboards you already use, and a terminal in
which you paste commands. Do the parts in order.

| Part | When | How long (estimate) |
|---|---|---|
| [A. Preparation](#a-preparation) | any day | an hour or two, plus waiting for DNS |
| [B. Rehearsal on a copy](#b-rehearsal-on-a-copy) | any day before the release | two hours |
| [C. The release](#c-the-release) | a quiet hour | an hour, **of which 10 to 30 minutes the site doesn't work** |
| [D. The way back](#d-the-way-back) | only if something goes wrong | half an hour |
| [E. The first days](#e-the-first-days) | afterwards | a few minutes a day |

**Why the site has to be down for a moment.** The new version keeps its data differently. The old site can't
work with the changed database, and the new site can't work with the old one. So the new site is built first
but kept waiting, then the database is changed, then the new site is switched on.

**Two rules:**

- `main` goes live on its own. Don't merge the new version into `main` before step C1.
- Never try something on the live database that you haven't done on the copy.

Some names in the dashboards may have changed since this was written (December 2026). What was tried out and
what comes from Supabase's and Vercel's documentation is listed [at the end](#what-has-been-tested).

---

## A. Preparation

### A1. Replace the leaked keys – do this today

Old versions of the code contain keys, and anyone who can see the repository can read them there, even though
the current version doesn't have them. Deleting them from the code isn't enough; they have to stop working.

1. **Resend** (sends the invitation emails): open [resend.com/api-keys](https://resend.com/api-keys). **Two**
   different keys were leaked. Delete every key you see there, then *Create API Key*, permission *Sending
   access*. Copy it to a password manager. Look through *Emails* for messages that you didn't send.
2. **Supabase access tokens**: open
   [supabase.com/dashboard/account/tokens](https://supabase.com/dashboard/account/tokens). Delete every token
   that you don't know. (The leaked setting with this name held only the public "anon" key, but looking costs
   nothing.)
3. **Database password**, only if you ever put it into a file or a chat: *Database → Settings → Reset database
   password*.

The Supabase address and "anon" key were in the code too. They are public by design and in every visitor's
browser. What protects the data are the rules that step C5 installs, **which the live database may not have
yet**. That is a reason not to wait long with the release.

*You should see:* only the new key in Resend. Until C2, the old site sends no invitation emails; that is fine.

### A2. Choose the plans

| | Supabase Free | Supabase Pro |
|---|---|---|
| Backups | **none** | daily, the last 7 days |
| Unused project | paused after about 7 days without activity | never paused |
| Database | 500 MB, then read-only for everyone | 8 GB included, more for a fee |
| Uploaded files | 1 GB | 100 GB included |
| People connected at once, for live editing | 200 | 500 included |
| Live messages | 100 a second, 2 million a month | 5 million a month included, higher rate |
| Check passwords against leaked ones | no | yes |

(Sources: [billing](https://supabase.com/docs/guides/platform/billing-on-supabase),
[backups](https://supabase.com/docs/guides/platform/backups),
[pausing](https://supabase.com/docs/guides/platform/free-project-pausing), [Realtime
limits](https://supabase.com/docs/guides/realtime/limits). Read in December 2026; for the price see
[supabase.com/pricing](https://supabase.com/pricing).)

**Recommendation: Pro, if strangers can sign up or if anyone would miss their code.** Not because of size, but
because of backups, and because on Free a handful of accounts can fill the database and stop the site for
everyone. Free is fine for a trial among people you know. Then do both of these: set up the daily backup
([BACKUPS.md](BACKUPS.md)), and lower the limits in step C6.

Live editing on Free: a message counts once for each person who receives it. The app stays below about 80 a
second per file, so one group typing without a break uses up the month's 2 million in about 7 hours.

The plan belongs to an *organization*, and a second project in a Pro organization costs extra. Keep the test
copy of part B in a separate Free organization.

### A3. An address for emails

Without this, **new users can't sign up**: Supabase's own sender only writes to members of your team, and only
2 emails an hour, on every plan ([source](https://supabase.com/docs/guides/auth/auth-smtp)).

You need a domain of your own; an address ending in `vercel.app` doesn't work.

1. Resend → *Domains → Add domain*. Enter the DNS records it shows at the company where you bought the domain.
2. Wait until the domain says **Verified** (minutes to a day). *If it doesn't:* compare the records letter by
   letter; some companies add the domain name to the record's name themselves, so that it appears twice.
3. Leave *click tracking* and *open tracking* off. They change the links in the emails, and changed links can
   stop working.

Resend's free plan allows 100 emails a day and 3,000 a month, for sign-ups, password resets and invitations
together.

### A4. A terminal with the tools

You need Node 22, Docker and the code. The simplest way that installs nothing on your computer is a GitHub
Codespace, a computer in the browser: on the repository's page, switch to the branch with the new version,
then *Code → Codespaces → Create codespace*. On your own computer, use Docker Desktop, and on Windows the
"Ubuntu" terminal (WSL).

In the terminal, in the folder with the code (on a Mac, type `bash` and press Enter first):

```bash
node --version      # v22 or newer. If older: nvm install 22
docker info | head -3   # shows "Client:", and no error about a daemon
npm ci
npx supabase --version  # 2.122.1 or newer
```

Now paste this. It defines a short command, `db`, that runs SQL on a database. **Paste it again whenever you
open a new terminal.**

```bash
mkdir -p ~/colab-ops && chmod 700 ~/colab-ops
db() { docker run --rm -v "$PWD:/work" -v "$HOME/colab-ops:/ops" -w /work postgres:17 psql -X -v ON_ERROR_STOP=1 -P pager=off "$@"; }
```

`~/colab-ops` is where backups go. They contain email addresses and private code: never put them into the
repository, and delete the codespace when you are done (after downloading the backup, see C3).

### A5. The connection string

A connection string is the address of a database with the password in it. Handle it like a password.

1. Supabase dashboard → the live project → **Connect** (at the top) → **Session pooler** → copy the string. It
   looks like `postgresql://postgres.abcdefgh:[YOUR-PASSWORD]@aws-0-….pooler.supabase.com:5432/postgres`. (Not
   "Direct connection": that one needs IPv6. Not "Transaction pooler": that one, port 6543, can't be used for
   this.)
2. Replace `[YOUR-PASSWORD]`, brackets included, by the database password. If you don't know it: *Database →
   Settings → Reset database password*. Choose one of only letters and digits; other characters would have to
   be written in a special way.
3. In the terminal, paste this, press Enter, paste the string, press Enter. Nothing appears while you paste;
   that is intended. Like the `db` command, it is forgotten when you close the terminal.

```bash
read -rsp 'Live database: ' LIVE; echo; export LIVE
```

Then check it:

```bash
db "$LIVE" -c 'select current_user, count(*) as accounts from auth.users'
```

*You should see* `postgres` and about the number of accounts you expect. *If not:* "password authentication
failed" means step 2 went wrong; "could not translate host name" or a timeout means that the string isn't the
session pooler's.

---

## B. Rehearsal on a copy

This finds out what is in the live database before it matters. Everything here changes only the copy.

### B1. Create the copy

1. Dashboard → *New project* in a **Free** organization, name `colab-staging`, same region as the live one.
   Choose a password of letters and digits.
2. Get its session pooler string as in A5, and:

```bash
read -rsp 'Staging database: ' STAGE; echo; export STAGE
```

```bash
db "$STAGE" -c "select count(*) as tables from pg_tables where schemaname = 'public'"
```

*You should see* `0`. **If it isn't 0, stop: this may be the live database.**

3. Save the live database, and load it into the copy. The first command only reads.

```bash
DB="$LIVE" bash scripts/backup.sh ~/colab-ops/rehearsal
db "$STAGE" -1 -f /ops/rehearsal/schema.sql -c 'set session_replication_role = replica' -f /ops/rehearsal/data.sql
```

*You should see* after the first one `Saved to …: 12 accounts, 30 projects, …` with believable numbers, and
after the second many lines and no `ERROR`. The second changes everything or nothing, so after an error you
can repeat it.

*If there is an error:*
- `Cannot connect to the Docker daemon`: start Docker Desktop.
- `permission denied` or `already exists` for something in `auth` or `storage`: the copy runs a newer or older
  version of Supabase than the live project. Remove the lines from `COPY "storage"."…"` to the next `\.` that
  the message names from `data.sql` and repeat. Accounts (`"auth"."users"`, `"auth"."identities"`) must stay.
- `extension "…" is not available`: turn it on in the copy under *Database → Extensions*, and repeat.

### B2. Look for problems

```bash
db "$STAGE" -f scripts/preflight.sql
```

This only reads. You can also paste the content of [`scripts/preflight.sql`](../scripts/preflight.sql) into
the dashboard's *SQL Editor* and press *Run*, where the table is easier to read. Each line is one finding,
with what to do in the last column:

- **STOP**: has to be fixed, or a migration fails or the new site breaks.
- **CHECK**: decide. The migrations run either way.
- **INFO**: nothing to do.

Copy the statements from the last column that you want to use into a new file `~/colab-ops/fixes.sql`, one
below the other, each ending in `;`. Replace `…` by the ids from the third column. For example:

```sql
alter table public.file_tree alter column name type text;
update public.users set name = 'ada-2' where id = '00000000-0000-4000-8000-000000000002';
```

Whoever gets a new username should hear about it from you: the addresses of their repositories change.

**If it mentions a sign-up trigger,** save its text (third column) and don't throw it away: the way back needs
it.

**Did you ever delete an account in the dashboard, or plan to?** That also deletes all repositories the person
owns, for everyone who works in them.

Apply the file and look again, until the first line says `OK`:

```bash
db "$STAGE" -1 -f /ops/fixes.sql
db "$STAGE" -f scripts/preflight.sql
```

An error in one statement undoes the whole file, so correct it and repeat. Once it has worked, empty the file
only if you want to add more statements for the copy; the live database needs all of them, so keep a complete
one.

### B3. Run the migrations

A migration is a file that changes the database, in `supabase/migrations`. The Supabase CLI runs those that a
database doesn't have yet, in order, and writes down which ones ran.

**First decide about `0003`.** It deletes the old task board (tasks, labels, comments on tasks) **for good**.
The new site has no task board. If you want to keep the data, run this first, which marks the file as done
without running it:

```bash
npx supabase migration repair --status applied 0003 --db-url "$STAGE"
```

Then:

```bash
npx supabase db push --include-all --dry-run --db-url "$STAGE"
npx supabase db push --include-all --db-url "$STAGE"
```

*You should see* after the first command a list from `0000_baseline.sql` to `0009_limits.sql` (without `0003`
if you skipped it), and after the second, `Applying migration …` for each, and `Finished supabase db push.`

*If one fails:* that file changed nothing, the ones before it are done. Fix what the message names and run the
same command again; it continues where it stopped. `0002` lists the rows that need fixing by itself.

Check the result:

```bash
db "$STAGE" -f scripts/preflight.sql
```

*You should see* `OK` in the first line, and all numbers from 0000 to 0009 (except maybe 0003) after
"Migrations that have run".

<details>
<summary><b>Some migrations were already applied</b> (pasted into the SQL editor earlier)</summary>

The CLI doesn't know about those and runs them again. That is harmless: every file can run twice, as long as
the later ones run after it, which `db push` does. So normally there is nothing to do.

If `preflight.sql` says "Migration recorded but not applied", the CLI would *skip* a file that is needed. Run
the `repair` command from its last column (add `--db-url "$STAGE"`).

`npx supabase migration list --db-url "$STAGE"` shows what is written down.
</details>

### B4. Settings of the copy

In the staging project's dashboard:

1. *Authentication → URL Configuration*: *Site URL* = the address from B5 (come back when you have it).
   *Redirect URLs* → add the same address followed by `/auth/callback**`.
2. *Realtime → Settings*: turn **off** "Allow public access to channels" and save.

### B5. Try the new site with the copy

In Vercel → the project → *Settings → Environment Variables*, add these **for "Preview" only**. If a variable
exists for all environments, edit it so that it is only for *Production*, and add a second one for *Preview*.

| Name | Value |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | staging: *Project Settings → API* |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | staging: same page, the "anon" key |

**Don't set `RESEND_API_KEY` for Preview.** The copy contains real people, who would get real invitations.

Then *Deployments* → the newest one of the new version's branch → *⋯ → Redeploy*. (Variables only count for
builds made after the change.) Open its address, and put that address into B4.

*Check that it uses the copy, not the live data:* change your profile description there. It must not change on
the live site.

Sign in with your normal password (the copy has all accounts), or create a user under *Authentication → Users
→ Add user*. Then go through the [smoke test](#smoke-test), except for the steps marked "email".

### B6. Rehearse the way back

Do [D2](#d2-put-the-old-database-back) once with the copy: use `"$STAGE"` in place of `"$LIVE"`, and the
folder `rehearsal`. Then run B3 again. It is much easier to do this for the second time if it is ever needed.

**You are ready for the release if:** preflight says OK, the migrations ran, the smoke test passed, the way
back worked, and `~/colab-ops/fixes.sql` contains every fix.

---

## C. The release

Choose an hour in which few people work. Tell them that everything they don't commit before it is lost (the
old site doesn't store it).

### C1. Build the new site without switching it on

1. Vercel → *Settings → Environments → Production* → turn **off** "Auto-assign Custom Production Domains".
   From now on, a new version waits until you switch it on
   ([source](https://vercel.com/docs/deployments/promoting-a-deployment)).
2. Set the variables of C2.
3. Merge the pull request into `main` on GitHub.

*You should see* under *Deployments* a new production deployment that ends as **Staged** (not *Current*), and
the live address still shows the old site. **If it did go live**, go to *Deployments* → the previous one → *⋯
→ Instant Rollback*, and only then continue. (Vercel describes this for custom domains. If your site only has
its `.vercel.app` address, watch this step closely.)

### C2. Variables in Vercel

*Settings → Environment Variables*, for **Production**:

| Name | Value |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | as before |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | as before |
| `NEXT_PUBLIC_SITE_URL` | the site's address, `https://…`, without a `/` at the end |
| `RESEND_API_KEY` | the new key from A1. Mark it as *Sensitive*. |
| `INVITE_FROM_EMAIL` | `Colab Editor <invites@your-domain>`, with the domain from A3 |

Delete, if they exist: `NEXT_PUBLIC_SUPABASE_STORAGE_URL`, `NEXT_PUBLIC_SOCKET_URL`, `SUPABASE_ACCESS_TOKEN`.
The new version doesn't use them.

If you change one after the merge, choose *Redeploy* on the staged deployment; otherwise the change isn't in
it.

### C3. Save the live database

```bash
DB="$LIVE" bash scripts/backup.sh ~/colab-ops/before-release
tar -C ~/colab-ops -czf ~/colab-ops/before-release.tar.gz before-release fixes.sql && ls -lh ~/colab-ops
```

*You should see* `Saved to …` with believable numbers. **Don't continue without it.** In a codespace, also
copy the file to your own computer: `cp ~/colab-ops/before-release.tar.gz .`, then right-click it in the file
list → *Download*, then `rm before-release.tar.gz`.

What people do on the old site after this moment is lost if you have to go back. So continue right away.

### C4. Fix the live data

From here, until C7 is done, the site doesn't work properly.

```bash
db "$LIVE" -f scripts/preflight.sql
db "$LIVE" -1 -f /ops/fixes.sql
db "$LIVE" -f scripts/preflight.sql
```

*You should see* at the end `OK` in the first line. *If there is a new STOP line,* someone added something
since the rehearsal: do what the last column says.

### C5. Run the migrations

The first line only if you want to keep the task board (see B3):

```bash
npx supabase migration repair --status applied 0003 --db-url "$LIVE"
```

```bash
npx supabase db push --include-all --db-url "$LIVE"
db "$LIVE" -f scripts/preflight.sql
```

*You should see* the same as in the rehearsal. *If one fails and you can't fix it in a few minutes:* go to
[D2](#d2-put-the-old-database-back). The old site is still there.

### C6. Settings in the live project's dashboard

| Where | What | Why |
|---|---|---|
| *Realtime → Settings* | "Allow public access to channels" **off**. Save, open the page again, and look that it is off. | With it on, strangers can read and write unprotected channels. The new site doesn't need them. |
| *Authentication → Sign In / Providers → Email* | "Confirm email" **on** | Invitations by email trust confirmed addresses. With it off, anybody could claim someone else's. |
| same page | Minimum password length: 8 | The default is 6. |
| same page, GitHub and Google | on, if you offer them. At GitHub and Google, the callback address must be `https://<project>.supabase.co/auth/v1/callback`, as shown there. | The sign-in page always shows both buttons. |
| *Authentication → URL Configuration* | *Site URL*: `https://your-site`. *Redirect URLs*: `https://your-site/auth/callback**`. Remove what you don't know. | Links in emails lead there. The two `**` matter: the app adds `?next=…`, and without them people end up on the start page. |
| *Authentication → Emails → SMTP Settings* | On. Sender: an address of your domain. Host `smtp.resend.com`, port `465`, user `resend`, password: a Resend API key (make a second one for this). | See A3. |
| *Authentication → Rate Limits* | Emails per hour: turning on SMTP sets 30. That is fine to begin with. | More at once are refused; people then have to try again later. |
| *Authentication → Emails → Templates* | Change the texts if you like, but keep `{{ .ConfirmationURL }}` in them. | It is the link. |
| *Project Settings → JWT Keys* (or *API*) | Access token expiry: 3600 seconds, the default, or less | Someone removed from a project can watch an open file until their token expires. They can't change anything. |

**On the Free plan, also lower the storage limits.** The migrations set them for Pro, where one account may
store 2 GB:

```bash
db "$LIVE" -f scripts/limits-free-plan.sql
```

*You should see* six rows. To change a limit later, edit the table `limits` in the *Table Editor*; it applies
at once.

### C7. Switch on the new site

Vercel → *Deployments* → the **Staged** one → *⋯ → Promote to Production*.

*You should see* it become *Current* within a minute, and the live address show the new site. Reload with
Ctrl+Shift+R (Mac: Cmd+Shift+R).

### Smoke test

Use two browsers with two accounts, for example a normal and a private window. Work in a new repository, not
in someone's.

1. Signed out: open the start page, and a public repository of yours. It shows its files. A **private** one
   says "not found".
2. Sign in. Your old repositories are all there; open a few old files, and *Commits*.
3. *(email)* In the private window, create an account with another address of yours. The email arrives, its
   link opens the site (open it in that same window), you choose a username.
4. *(email)* Use "Forgot password?" for that account.
5. Sign in with GitHub and with Google, if you offer them.
6. Create a private repository with a README. It is shown below the file list.
7. Create a file, edit it, commit. The commit is in *Commits*, with the right change.
8. *(email)* *Settings → Members*: invite the second account by email, role *write*. Accept in the other
   window.
9. Open the same file in both windows and type in both. Each sees the other's text and cursor within a second.
   *If not*, and only a reload shows it, live messages don't get through: see the first line of C6, and
   *Realtime → Inspector / Logs*.
10. Type something, don't commit, close both windows, open the file again. The text is still there.
11. Upload a profile picture.
12. Remove the second account from the repository. It now says "not found" there.
13. Delete the test repository.

*If 2, 6 or 7 fail,* go to part D. Smaller things can be repaired while the site runs.

### C8. Tidy up

- Turn "Auto-assign Custom Production Domains" on again, **unless** you want to release by hand from now on.
  For versions with a new migration, see [CONTRIBUTING.md](../CONTRIBUTING.md#adding-a-migration).
- Policies on the old picture bucket `profile-photo` that allow *uploads* can go (preflight lists them). Keep
  the bucket: old profile pictures are loaded from it.
- Store `before-release.tar.gz` in a safe place, for example a password manager with file storage. Delete the
  codespace and the staging project after a week or so; both contain copies of everything.
- Set up the backup ([BACKUPS.md](BACKUPS.md)), or check in the dashboard under *Database → Backups* that Pro
  makes them.
- Send people a message with what changed: usernames are lowercase now; READMEs written on the old project
  page have to be put into a file `README.md` (preflight says how many there are).

---

## D. The way back

**Has the new site been switched on, and is only a part broken?** Usually it is better to stay and repair it.
Going back loses everything that people did since C3.

### D1. Switch back the site

Only if C7 was done: Vercel → *Deployments* → *⋯ → Instant Rollback* on the previous one. The Hobby plan only
offers the one directly before ([source](https://vercel.com/docs/instant-rollback)), which is the old site if
you released only once.

The rollback doesn't touch variables or the database, and Vercel won't put new versions live by itself until
you undo it.

### D2. Put the old database back

**This deletes everything in the app's tables and loads the backup of C3.** Accounts and uploaded pictures
stay.

```bash
ls -l ~/colab-ops/before-release        # four files, none empty
db "$LIVE" -1 -f scripts/reset-public.sql -f /ops/before-release/schema.sql \
  -c 'set session_replication_role = replica' -f /ops/before-release/public-data.sql
```

*You should see* no `ERROR`. If there is one, nothing was changed.

Then make the CLI forget the migrations, so that the next attempt runs them all again:

```bash
npx supabase migration repair --status reverted 0000 0001 0002 0003 0004 0005 0006 0007 0008 0009 --db-url "$LIVE"
```

(If some had been recorded before the release, leave those out.)

Three things aren't in the backup:

- **The sign-up trigger,** if B2 showed one. Paste its text (`CREATE TRIGGER …`) into the SQL editor and run
  it. Without it, new accounts on the old site have no profile.
- **The setting "Allow public access to channels"** (*Realtime → Settings*). Turn it on again; the old site's
  live editing needs it.
- **Policies on storage that you deleted by hand.** The old site can't upload pictures without its own.

### D3. Before trying again

Repeat part B with a fresh copy, find out what was different, and add it to `fixes.sql`.

---

## E. The first days

Daily for a week, then weekly:

| Look at | Where | Worry if |
|---|---|---|
| Size of the database | the query below | more than 350 MB on Free. At 500 MB, Supabase makes it read-only. |
| Failed requests | Supabase → *Logs → Postgres* and *Auth* | the same error again and again |
| Errors of the site | Vercel → *Logs*, filter "Error" | `Could not…`, `Resend refused…` more than now and then |
| Live messages | Supabase → *Reports → Realtime*, and organization → *Usage* | near the plan's limits. Then live editing stutters; no text is lost, because it is also stored in the database. |
| Emails | Resend → *Emails* | "bounced" or "complained" |
| Backup | GitHub → *Actions*, or *Database → Backups* | the last good one is older than two days |

In the SQL editor:

```sql
select pg_size_pretty(pg_database_size(current_database())) as whole_database;

-- Who stores the most
select u.name, pg_size_pretty(sum(s.bytes)) as stored, count(*) as projects
  from public.project_storage s
  join public.projects p on p.id = s.project_id
  join public.users u on u.id = p.created_by
 group by u.id, u.name order by sum(s.bytes) desc limit 10;
```

**The database is read-only** ("cannot execute … in a read-only transaction"): it is full. Upgrade the plan,
or make room as described in [Supabase's guide](https://supabase.com/docs/guides/platform/database-size).

**The project is paused** (Free, after a week without visitors): dashboard → *Restore*. Supabase warns by
email about a week before.

**Someone misuses the site:** *Authentication → Users* → the user → *Ban user*. Don't delete them if others
work in their repositories: these would be deleted too.

**A change of keys is coming:** Supabase is replacing the "anon" key by "publishable" keys
(`sb_publishable_…`) and has announced that the old kind will stop working; its documentation names dates
between late 2026 and early 2027. Watch for emails about it. The new key goes into the same variable,
`NEXT_PUBLIC_SUPABASE_ANON_KEY`, followed by a redeploy. That hasn't been tested with this app: try it on
staging first.

---

## What has been tested

Tested on a local PostgreSQL 16 set up like Supabase's (the role `postgres` is not a superuser), with a
made-up old database that has the problems described in B2, by `node scripts/upgrade-test/run.mjs`:

- `preflight.sql` finds them, in read-only mode; the fixes from its last column work.
- `supabase db push` (CLI 2.122.1) accepts the names `0000_…` to `0009_…`, applies each file completely or not
  at all, and records it. `migration repair` skips `0003`, and brings order into a database where some files
  were pasted by hand.
- The backup, loaded into an empty project; the way back (D2), after which all rows are as before; and the
  release again after that.
- After the migrations: old files, history and members are there; reading, committing, live drafts, creating
  and deleting projects, and sign-up work.
- With Supabase's own authentication server: which redirect addresses are accepted (the `**`).

**Not tested, taken from documentation:** everything in the dashboards of Supabase, Vercel, Resend and GitHub;
the session pooler; `supabase db dump` in Docker (tested was the script it runs, with a local `pg_dump`); the
`db` command's Docker part; Codespaces; PostgreSQL 15 and 17, which hosted projects use; and your real
database, whose structure isn't known. That is what the rehearsal is for.

You can also rehearse without a second Supabase project, on Linux with PostgreSQL 16 (as in the
[README](../README.md#try-it-on-your-computer)):

```bash
node scripts/upgrade-test/run.mjs --schema ~/colab-ops/rehearsal/schema.sql --data ~/colab-ops/rehearsal/data.sql --fixes ~/colab-ops/fixes.sql
```
