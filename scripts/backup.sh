#!/usr/bin/env bash
# Saves a Supabase database (accounts, projects, everything but uploaded pictures) to a new
# directory. Needs Docker, because "supabase db dump" runs pg_dump in a container.
#
#   DB="postgresql://postgres.…" bash scripts/backup.sh ~/backup-live
#
# The files hold email addresses, password hashes and private code. Don't put them in a repository
# or a shared folder. Restoring: docs/BACKUPS.md.
set -euo pipefail

target=${1:?usage: DB=<connection string> bash scripts/backup.sh <new directory>}
: "${DB:?Set DB to the connection string of the database (dashboard: Connect > Session pooler)}"
[ ! -e "$target" ] || { echo "$target exists already; choose another name." >&2; exit 1; }
cd "$(dirname "$0")/.."
supabase=${SUPABASE_CLI:-node_modules/.bin/supabase}

umask 077
mkdir -p "$target"
trap '[ $? = 0 ] || echo "FAILED. $target is not a complete backup." >&2' EXIT
"$supabase" db dump --db-url "$DB" --role-only -f "$target/roles.sql"
"$supabase" db dump --db-url "$DB" -f "$target/schema.sql"
"$supabase" db dump --db-url "$DB" --data-only --use-copy -f "$target/data.sql"
# Only this app's tables, for going back in place, where the accounts are still there.
"$supabase" db dump --db-url "$DB" --data-only --use-copy --schema public -f "$target/public-data.sql"

# A dump that broke off, or of the wrong project, should not pass for a backup.
grep -q 'CREATE TABLE.*"public"."projects"' "$target/schema.sql" || { echo "schema.sql has no table projects." >&2; exit 1; }
for table in '"auth"."users"' '"public"."users"' '"public"."projects"'; do
  grep -q "^COPY $table " "$target/data.sql" || { echo "data.sql has no rows of $table." >&2; exit 1; }
done
for file in data.sql public-data.sql; do
  grep -q 'PostgreSQL database dump complete' "$target/$file" || { echo "$file is cut off." >&2; exit 1; }
done

count() { awk -v start="COPY $1 " 'index($0, start) == 1 { on = 1; next } on && $0 == "\\." { exit } on { n++ } END { print n + 0 }' "$target/data.sql"; }
echo "Saved to $target: $(count '"auth"."users"') accounts, $(count '"public"."projects"') projects, $(count '"public"."commits"') commits."
