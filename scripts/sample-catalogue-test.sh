#!/usr/bin/env bash
# The sample catalogue's own test: load it twice into a fresh database on
# runway's schema, and fail unless the second run changes nothing and the first
# loaded everything the loader promises.
#
#   devenv shell -- ./scripts/sample-catalogue-test.sh
#   nix run .#sample-catalogue-test     (from the repository root)
#
# It needs the Postgres and RustFS that devenv runs, reached through PGHOST and
# PGPORT and the RUNWAY_S3_* settings, sqlx and psql on PATH, and runway's
# migrations in RUNWAY_MIGRATIONS. It drops its database when it ends.
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(cd -- "$SCRIPT_DIR/.." && pwd)
MIGRATIONS_DIR=${RUNWAY_MIGRATIONS:?RUNWAY_MIGRATIONS must name runway migrations}
SAMPLE_CATALOGUE=${RUNWAY_SAMPLE_CATALOGUE:-$REPO_ROOT/scripts/sample-catalogue.sh}
DB_NAME=runway_site_sample_test_$$_$RANDOM
DB_USER=${PGUSER:-$(id -un)}
DATABASE_URL="postgres:///$DB_NAME?host=$PGHOST&port=$PGPORT&user=$DB_USER"

log() { printf '==> %s\n' "$*" >&2; }
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }

cleanup() { dropdb --if-exists --force "$DB_NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT
trap 'exit 130' INT TERM

command -v sqlx >/dev/null || fail "sqlx is not on PATH"
command -v psql >/dev/null || fail "psql is not on PATH"
command -v aws >/dev/null || fail "aws is not on PATH"

psql_db() {
  psql --no-psqlrc --quiet --no-align --tuples-only --username "$DB_USER" \
    --dbname "$DB_NAME" --set ON_ERROR_STOP=on "$@"
}

counts() {
  psql_db --command "SELECT (SELECT count(*) FROM designer),
                            (SELECT count(*) FROM collection),
                            (SELECT count(*) FROM image_collection),
                            (SELECT count(*) FROM image),
                            (SELECT count(*) FROM rendition),
                            (SELECT count(*) FROM stored_object)"
}

log "creating $DB_NAME"
createdb --username "$DB_USER" --maintenance-db postgres "$DB_NAME" ||
  fail "could not create $DB_NAME"

log "applying runway's migrations"
sqlx migrate run --source "$MIGRATIONS_DIR" --database-url "$DATABASE_URL" >/dev/null ||
  fail "could not apply runway's migrations"

log "loading the sample catalogue"
DATABASE_URL="$DATABASE_URL" "$SAMPLE_CATALOGUE" ||
  fail "the sample catalogue did not load"

first=$(counts) || fail "could not count the loaded catalogue"
[ "$first" = "5|8|10|20|40|40" ] ||
  fail "the sample catalogue holds '$first', not 5|8|10|20|40|40"

log "loading it again; nothing may change"
DATABASE_URL="$DATABASE_URL" "$SAMPLE_CATALOGUE" ||
  fail "the second load failed instead of doing nothing"
second=$(counts) || fail "could not count the catalogue after the second load"
[ "$first" = "$second" ] || fail "the second load changed $first into $second"

log "all sample catalogue tests passed"
