# Backups

A backup contains email addresses, password hashes and the code of private repositories. Wherever it lies,
only you should be able to read it.

| Supabase plan | What to do |
|---|---|
| Pro | Supabase makes one every day and keeps 7 (*Database → Backups*). Make [one by hand](#by-hand) before every release with a migration. |
| Free | There are none. Set up the [daily backup](#every-day-with-github), or make one by hand regularly. |

**No backup contains uploaded pictures**, neither ours nor Supabase's
([source](https://supabase.com/docs/guides/platform/backups)). In this app those are only profile pictures.

## By hand

With the terminal and connection string from [LAUNCH.md, A4 and A5](LAUNCH.md#a4-a-terminal-with-the-tools):

```bash
DB="$LIVE" bash scripts/backup.sh ~/colab-ops/$(date +%Y-%m-%d)
```

It prints how many accounts, projects and commits it has saved, or `FAILED`. It writes four files:
`schema.sql` (the tables), `data.sql` (all rows, with the accounts), `public-data.sql` (only the app's rows)
and `roles.sql` (only needed if you created database roles yourself).

## Every day, with GitHub

[`.github/workflows/backup.yml`](../.github/workflows/backup.yml) saves the database every night, encrypts it,
and keeps it for 30 days. It does nothing until you set it up.

It is encrypted with a *public* key, which can only lock. The *private* key, which opens it, stays with you,
so nobody who gets into GitHub can read the backups. **If you lose the private key, the backups are
worthless.**

1. **Where:** in a **private** repository. The workflow refuses to run in a public one, because there anybody
   could download the backups. If the app's repository is public, create a new private one, for example
   `colab-editor-backups`, and put only this file into it, at the same path `.github/workflows/backup.yml`.
2. **Make the keys.** In a terminal with [age](https://github.com/FiloSottile/age) (Codespace or Ubuntu: `sudo
   apt-get install -y age`; Mac: `brew install age`):

   ```bash
   age-keygen
   ```

   It prints a line `# public key: age1…` and a line `AGE-SECRET-KEY-1…`. Save both in your password manager.
3. **Tell GitHub.** In the private repository, *Settings → Secrets and variables → Actions*:
   - *Secrets → New repository secret*: `SUPABASE_DB_URL` = the session pooler string with the password
     ([A5](LAUNCH.md#a5-the-connection-string)).
   - *Variables → New repository variable*: `BACKUP_AGE_RECIPIENT` = the **public** key, `age1…`. Never put
     the secret key there.
4. **Try it.** *Actions → Database backup → Run workflow*. After a few minutes it is green, and the run's page
   has an artifact `database-backup`. Do the [test](#test-it) below with it.

Good to know:

- Whoever can change files in that repository can get at the database password. Don't add people to it.
- If you change the database password, change the secret too.
- GitHub emails you when a run fails. It doesn't when runs just stop, so look now and then: the last one
  should be from last night.
- 30 days at 5 MB a day is 150 MB. GitHub's plans include a limited amount of storage and minutes for private
  repositories; see *Settings → Billing* of your account.
- Each run downloads the whole database, which counts towards Supabase's traffic (5 GB a month on Free): fine
  up to a database of about 100 MB.

## Open a backup

Download the artifact from the run's page and unzip it. Put the secret key into a file `key.txt`, then:

```bash
mkdir -p ~/colab-ops/restore
age -d -i key.txt colab-editor-*.tar.gz.age | tar -xz -C ~/colab-ops/restore
rm key.txt
```

## Test it

A backup that was never restored is only a hope. Do this once after setting it up, then every few months.

Create an empty project in a Free Supabase organization, set `STAGE` as in [B1](LAUNCH.md#b1-create-the-copy),
and restore into it:

```bash
db "$STAGE" -1 -f /ops/restore/schema.sql -c 'set session_replication_role = replica' -f /ops/restore/data.sql
db "$STAGE" -c 'select (select count(*) from auth.users) as accounts, (select count(*) from public.projects) as projects, (select max(committed_at) from public.commits) as last_commit'
```

*You should see* numbers like those of the live site, and a recent date. Delete the project afterwards.

## Restore

**The project is there, but data was damaged or deleted.** On Pro: *Database → Backups → Restore*. The site is
down meanwhile, and everything since the backup is lost. From a file, do [D2 in
LAUNCH.md](LAUNCH.md#d2-put-the-old-database-back) with the backup's folder, but without its `migration
repair`, and then:

```bash
npx supabase migration repair --status reverted 0000 0001 0002 0003 0004 0005 0006 0007 0008 0009 --db-url "$LIVE"
npx supabase migration repair --status applied 0003 --db-url "$LIVE"   # if you have kept the task board
npx supabase db push --include-all --db-url "$LIVE"
```

This runs the migrations again, which adds what isn't in the files: the sign-up trigger, and the rules for
live channels and pictures. It changes no data. **Without it, sign-up and live editing don't work.** (List
newer migrations in the first line too, if there are any.)

If only one repository was lost, don't replace everything. Restore into an empty project and copy the text of
the files from there.

**The project is gone.** Create a new one, restore as in [Test it](#test-it), then run the last two of the
commands above with the new project's string. Then do
[C6](LAUNCH.md#c6-settings-in-the-live-projects-dashboard) again (all settings are gone too), put the new
address and anon key into Vercel ([C2](LAUNCH.md#c2-variables-in-vercel)) and redeploy. People keep their
passwords but have to sign in again, and profile pictures are missing.

The restore into an empty project and in place are tested by `node scripts/upgrade-test/run.mjs`, and
encrypting and opening were tried by hand, all on a local database. The workflow itself hasn't run on GitHub
yet.
