# Local stack

A stand-in for Supabase on this machine, without Docker, so that the unmodified app and
supabase-js can run against real services. For tests only.

```sh
# Run until Ctrl-C; prints the variables the app needs
node scripts/local-stack/start.mjs

# Run a command with those variables, then stop and clean up; exits with its status
node scripts/local-stack/start.mjs -- npm run dev

# Empty a running stack (keeps the schema and what the migrations inserted)
node scripts/local-stack/reset.mjs http://127.0.0.1:<port>

# End-to-end tests; the stack's own tests
LOCAL_STACK_PORT=47311 node scripts/local-stack/start.mjs -- npx playwright test
node scripts/local-stack/start.mjs -- node --test --test-force-exit scripts/local-stack/stack.test.mjs
```

It needs Linux (x64 or arm64), Node 22, PostgreSQL 16 programs, `curl`, `tar` and `xz`. The first
start downloads PostgREST and GoTrue (about 30 MB) and checks their SHA-256, pinned in
`lib/binaries.mjs`. Later starts take one or two seconds.

It always creates its own database in a new directory under `/tmp`, reached through a unix socket,
and takes no database address. `reset.mjs` and the Playwright configuration refuse any host other than
this machine.

| Variable | Default | |
|---|---|---|
| `LOCAL_STACK_PORT` | a free port | The gateway. Set it when running a production build: Next.js compiles the address into the app. All other ports are always free ones. |
| `LOCAL_STACK_SITE_URL` | `http://127.0.0.1:3000` | Where GoTrue sends people if a redirect isn't allowed |
| `LOCAL_STACK_REDIRECT_URLS` | any port on this machine | GoTrue's allow list |
| `LOCAL_STACK_CACHE` | `~/.cache/colab-local-stack` | Downloaded programs |
| `LOCAL_STACK_KEEP=1` | | Keep the directory with the logs and data after stopping |
| `LOCAL_STACK_REALTIME_MAX_BYTES` | 262144 | Largest broadcast (Supabase's Free plan) |
| `PG_BIN` | detected | Directory with `initdb` and `postgres` |

If the process is killed with SIGKILL it can't clean up: stop the `postgres`, `auth` and
`postgrest` processes whose command line names `/tmp/colab-stack-…` or the cache directory.

## What is real

- **PostgreSQL 16** with every file in `supabase/migrations`, applied as the role `postgres`, which
  as on Supabase is **not** a superuser and may only manage policies in `storage` and `realtime`.
- **PostgREST 14.18**: `/rest/v1`, at most 1000 rows, with Supabase's statement timeouts.
- **GoTrue 2.200.0** (supabase/auth): `/auth/v1`, email confirmation on, at least 6 characters for a password.

## What is imitated

Written from supabase-js's source and knowledge of Supabase's behaviour, not from its server code.

- **Gateway** (`lib/gateway.mjs`): checks the API key, answers CORS, routes requests.
- **Storage** (`lib/storage.mjs`): upload, update, upsert, download, public URLs, list and remove. Runs each
  statement on `storage.objects` as the user, so the policies decide, and checks the bucket's size
  and type limits. No signed URLs, moving, copying, image transformations or resumable uploads.
- **Realtime** (`lib/realtime.mjs`): protocol versions 1.0.0 and 2.0.0, broadcast (JSON, binary, `ack`, `self`,
  over HTTP), presence, token refresh and expiry, `realtime.send`. Private channels try a select or an insert on
  `realtime.messages` as the user in a transaction that is rolled back. No `postgres_changes`, replay or `persist`.
- **Email**: an SMTP server that keeps messages in memory.

## Known differences from Supabase

- No limits on requests, connections or messages, and emails can be sent at any rate (Supabase: one per address
  per minute). Emails use GoTrue's default texts.
- Tokens are signed with HS256 and a fixed key; new Supabase projects use asymmetric keys.
- No OAuth providers, dashboard, edge functions, `pg_graphql`, `pg_net`, vault or `pg_cron`.
- `realtime.messages` has one partition instead of one a day, and rows are never removed.
- In a policy check, the `private` column is true and `payload` and `event` are null. Don't write policies that use them.
- As on Supabase, the answer of a policy is kept until the client sends a new token (at most an hour), so
  removing a member doesn't end an open channel at once.
- A broadcast that a policy refuses is dropped silently, and `ack` then times out, as on Supabase. A refused `track`
  is answered with an error; what Supabase answers there is not verified.
- A policy that raises an error refuses the channel with the reason `Policy error: …`, also written to the log.
- Data lives as long as the process.

## For tests

Requests to `/local/…` on the gateway, with the header `x-local-stack: 1`:

| | |
|---|---|
| `GET /local/mail?to=<address>&wait=<ms>&after=<id>` | Newest email (`{ id, subject, body, links }`), waiting for it if asked |
| `POST /local/reset` | Remove all data |
| `POST /local/realtime/faults` `{ topic?, delayMs?, jitterMs?, drop?, seed? }` | Delay, reorder (by jitter) or drop (0 to 1) broadcasts to clients. Without `topic`: all topics |
| `POST /local/realtime/faults` `{ accept: false }` | Refuse new realtime connections |
| `DELETE /local/realtime/faults?topic=` | Back to normal |
| `POST /local/realtime/disconnect` `{ topic? }` | Cut connections without a goodbye |

For SQL: `psql -h "$LOCAL_STACK_PG_DIR" -p "$LOCAL_STACK_PG_PORT" -U supabase_admin postgres`.
