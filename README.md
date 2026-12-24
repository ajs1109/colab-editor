# 🧠 Colab Editor

A code hosting site where people edit files together: repositories, a VS Code-style editor in which everyone
sees each other's typing live, and a commit for every change. Built with Next.js and Supabase.

🔗 [colab-editor.vercel.app](https://colab-editor.vercel.app)

## 📸 Screenshots

| Live editor | Commit | Repository |
|--------------|-------------|-----------|
| ![Two people's cursors in one file](./screenshots/editor-dark.webp) | ![The lines a commit changed](./screenshots/commit-dark.webp) | ![Files and README of a repository](./screenshots/repo-dark.webp) |

Taken from the running app by `scripts/screenshots.mjs`, which also makes the pictures of the landing page.

## What it does

- **Repositories**, public or private. Create, edit, rename, move and delete files and folders in the browser;
  READMEs are rendered.
- **Live editing.** See others' text and cursors while they type. Text that nobody has committed yet is kept
  when everyone leaves.
- **Commits.** Every change is one. Read the history, see what a commit changed, and browse the repository as
  it was then. If someone else committed first, you compare the versions instead of overwriting theirs.
- **Members.** Invite people by username or email as reader, writer or admin.
- **Accounts** by email, GitHub or Google, with a username and a public profile.
- Close a repository to make it read-only. Light and dark theme.

It doesn't have branches, pull requests, issues, binary files, or a way to run code.

## Try it on your computer

No Supabase account needed: a script starts a local stand-in with a real PostgreSQL and authentication server.
It needs **Linux** (on Windows, WSL), Node 22, PostgreSQL 16, `curl`, `tar` and `xz`.

```bash
sudo apt-get install -y postgresql-16 curl xz-utils
git clone https://github.com/ajs1109/colab-editor.git
cd colab-editor
npm ci
LOCAL_STACK_PORT=54321 npm run stack -- -- npm run dev
```

Open http://localhost:3000 and create an account. Any address will do, since no email leaves your computer. To
get the confirmation link, use this in a second terminal and open the link in the same browser:

```bash
curl -s -H 'x-local-stack: 1' 'http://127.0.0.1:54321/local/mail?wait=9000&to=me@example.com' | node -p 'JSON.parse(fs.readFileSync(0)).links[0]'
```

Ctrl+C stops everything **and deletes the data**. Signing in with GitHub or Google doesn't work here. More:
[scripts/local-stack](scripts/local-stack/README.md).

## Set it up with Supabase

For a **new** Supabase project. If you have a database from an older version of this app, follow
[docs/LAUNCH.md](docs/LAUNCH.md) instead.

1. **Database.** Copy the *Session pooler* string from the dashboard's *Connect* button, put the password in,
   and run:

   ```bash
   npm ci
   npx supabase db push --db-url 'postgresql://postgres.…'
   ```

   On the Free plan, also run [`scripts/limits-free-plan.sql`](scripts/limits-free-plan.sql) in the SQL
   editor.
2. **Dashboard settings**, as listed in [LAUNCH.md,
   C6](docs/LAUNCH.md#c6-settings-in-the-live-projects-dashboard). Two are essential: Realtime's "Allow public
   access to channels" **off**, and "Confirm email" **on**. Add `http://localhost:3000/**` to the redirect
   URLs for development.
3. **Variables.** `cp .env.example .env.local`, and fill it in.
4. `npm run dev`

**Deploying:** import the repository in [Vercel](https://vercel.com/new) and add the same variables. `main` is
deployed on every push; migrations aren't, see [CONTRIBUTING.md](CONTRIBUTING.md#adding-a-migration).
Supabase's Free plan has no backups: [docs/BACKUPS.md](docs/BACKUPS.md).

## Tests

```bash
npm run lint && npm run typecheck && npm test   # no database
npm run test:db                                 # migrations and permissions, needs PostgreSQL 16
npm run test:e2e                                # in a browser, needs the local stack
```

[CONTRIBUTING.md](CONTRIBUTING.md) has the rest.

## Where things are

| | |
|---|---|
| `src/app` | Pages and API routes (Next.js App Router) |
| `src/lib/collab` | Live editing with [Yjs](https://yjs.dev) and Monaco |
| `src/server`, `src/utils/supabase` | Reading data, permissions, commits |
| `supabase/migrations`, `supabase/tests` | Tables, permissions, functions, and their tests |
| `scripts`, `e2e` | Local stack, backups, upgrades; end-to-end tests |

| Document | |
|---|---|
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | How it works and why |
| [LAUNCH.md](docs/LAUNCH.md) | Upgrading a live site, step by step, and the way back |
| [BACKUPS.md](docs/BACKUPS.md) | Making, testing and restoring backups |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Checks, tests, migrations |

Issues and pull requests are welcome.
