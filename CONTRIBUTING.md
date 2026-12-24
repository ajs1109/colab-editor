# Contributing

Setting up: [README](README.md#try-it-on-your-computer). How the app works, and the rules it relies on:
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Checks

Run these before opening a pull request. CI runs the same ones.

| Command | What | Needs |
|---|---|---|
| `npm run lint` | ESLint | |
| `npm run typecheck` | TypeScript | |
| `npm test` | Unit tests | |
| `npm run test:db` | All migrations on a new database, then the database tests | PostgreSQL 16 |
| `npm run test:stack` | Tests of the local stand-in for Supabase | [local stack](scripts/local-stack/README.md) |
| `npm run test:e2e` | Builds the app and uses it in a browser | local stack, `npx playwright install chromium` |
| `node scripts/upgrade-test/run.mjs` | Upgrades an old database with awkward data, restores backups. Not in CI. | local stack |

Don't run `typecheck` while `next build` or `next dev` is starting in the same folder: they rewrite types that
it reads. To run `test:db` twice at the same time, give each its own `PGTEST_PORT`.

## Tests

- **Unit tests** lie next to the code, as `*.test.ts`. `src/test/fake-supabase.ts` replaces the database where
  a test is about the code around it.
- **Database tests** are in `supabase/tests`, and run in the order of their names. Each `*.test.sql` is one
  transaction that is rolled back; files without `.test` hold data and helpers. The first digit is the topic:
  1 permissions, 2 commits, 3 sign-up, 4 live editing, 5 members, 6 profiles, 7 limits, 9 rules for the whole
  schema. Test what must *not* work, too: as a stranger, as a reader, signed out.
- **End-to-end tests** are in `e2e`. How to operate a page belongs into `e2e/support/pages.ts`. Every test
  makes its own accounts.

A change to permissions or to SQL functions needs a database test. A fix needs a test that fails without it.

## Adding a migration

1. Create `supabase/migrations/NNNN_name.sql` with the next number. Never edit one that has been released.
2. It has to work on a database with real rows, and a second time. Use `if not exists`, `create or replace`,
   `drop … if exists`. If it needs data to be fixed by hand, stop with a message that lists the rows, as
   `0002` does.
3. No `begin` or `commit`: the CLI and the tests run each file in one transaction.
4. New table: turn on row-level security, `revoke all … from public, anon, authenticated`, then grant what is
   needed. New function: see [the rules](docs/ARCHITECTURE.md#permissions). Never change row-level security of
   tables in `realtime` or `storage`; that fails on Supabase.
5. If you replace a function, start from the newest migration that defines it.
6. Add tests, then run `npm run test:db`, `npm run test:e2e` and `node scripts/upgrade-test/run.mjs`.
7. In `scripts/preflight.sql`, add the migration to `migrations` and `own_objects`.

**Releasing it.** `main` goes live by itself, and the migration doesn't. If possible, write it so that the
running version keeps working: add first, use later, remove in a later release. Then:

1. Make a backup ([docs/BACKUPS.md](docs/BACKUPS.md)).
2. `npx supabase db push --db-url "$LIVE"` (with `--dry-run` first). [LAUNCH.md,
   A5](docs/LAUNCH.md#a5-the-connection-string) explains `$LIVE`.
3. Merge.

If the running version can't work with it, follow part C of [LAUNCH.md](docs/LAUNCH.md#c-the-release).

## Style

- Write comments for what the code can't say: why, and what would go wrong otherwise.
- All writes go through a route handler or an SQL function, with the user taken from the session.
- Never select `*` from `users`, and never send or log email addresses of others.
- New interface works in both themes, on a phone, and with the keyboard; loading, empty and error states are
  designed.
- Never commit keys. `.env.local` is ignored by Git.
