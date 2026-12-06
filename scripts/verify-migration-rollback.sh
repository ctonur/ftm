#!/usr/bin/env bash
# Proves a migration can be applied AND rolled back on a copy of real data, in a throwaway PostgreSQL container
# (no network, no volume):  restore a backup → pg_dump --schema-only → apply the migration → apply its rollback
# script → pg_dump --schema-only again → the two schema dumps must be identical, and no row may be lost.
#
#   scripts/verify-migration-rollback.sh <backup.tar.enc|dir> <migration-name>
# Example: scripts/verify-migration-rollback.sh backups/20261201T220146Z.tar.enc 20261201120000_pre_phase7_hardening
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd); cd "$ROOT"
_PP=${BACKUP_PASSPHRASE-}; set -a; . ./.env; set +a; [ -z "$_PP" ] || BACKUP_PASSPHRASE=$_PP
ENGINE=${CONTAINER_ENGINE:-$(command -v docker >/dev/null 2>&1 && echo docker || echo podman)}
SRC=${1:?usage: verify-migration-rollback.sh <backup> <migration-name>}; MIG=${2:?migration name}
IMAGE=${RESTORE_VERIFY_IMAGE:-trafik-gozu/postgres-postgis:17-3}; NAME="tg-rollback-verify-$$"; WORK=$(mktemp -d); chmod 700 "$WORK"
UP="$ROOT/services/api/prisma/migrations/$MIG/migration.sql"; DOWN="$ROOT/services/api/prisma/rollbacks/$MIG.down.sql"
trap '"$ENGINE" rm -f "$NAME" >/dev/null 2>&1; rm -rf "$WORK"' EXIT
fail=0; ok(){ echo "  ✓ $*"; }; bad(){ echo "  ✗ $*"; fail=1; }
[ -f "$UP" ] && [ -f "$DOWN" ] || { echo "missing $UP or $DOWN"; exit 2; }

if [[ "$SRC" == *.tar.enc ]]; then openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:BACKUP_PASSPHRASE -in "$SRC" | tar -x -C "$WORK" || { echo "decrypt failed"; exit 1; }; DIR=$(find "$WORK" -mindepth 1 -maxdepth 1 -type d | head -1); else DIR=$SRC; fi
"$ENGINE" run -d --name "$NAME" --network none -e POSTGRES_USER="$POSTGRES_USER" -e POSTGRES_PASSWORD=x -e POSTGRES_DB=postgres "$IMAGE" >/dev/null
for _ in $(seq 1 60); do "$ENGINE" exec "$NAME" pg_isready -U "$POSTGRES_USER" >/dev/null 2>&1 && break; sleep 1; done; sleep 2
P() { "$ENGINE" exec "$NAME" psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"; }
"$ENGINE" exec "$NAME" psql -U "$POSTGRES_USER" -d postgres -qc "CREATE DATABASE \"$POSTGRES_DB\"" >/dev/null
# Roles first: the dump contains GRANTs to them (a restore into a fresh cluster fails without them).
"$ENGINE" cp "$DIR/postgres-globals.sql" "$NAME:/tmp/globals.sql"; "$ENGINE" exec "$NAME" psql -U "$POSTGRES_USER" -d postgres -q -f /tmp/globals.sql >/dev/null 2>&1
"$ENGINE" cp "$DIR/postgres-app.dump" "$NAME:/tmp/app.dump"; "$ENGINE" cp "$UP" "$NAME:/tmp/up.sql"; "$ENGINE" cp "$DOWN" "$NAME:/tmp/down.sql"
"$ENGINE" exec "$NAME" pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --exit-on-error /tmp/app.dump && ok "backup restored" || { bad "restore failed"; exit 1; }

dump_schema() { "$ENGINE" exec "$NAME" pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --schema-only --no-owner | grep -v '^--' | grep -v '^$' | grep -Ev '^\\(un)?restrict '; }  # pg_dump 17 adds a random \restrict token per dump
counts() { for t in users reports locations evidence evidence_uploads evidence_derivatives report_status_history audit_logs; do echo "$t=$(P -tAc "select count(*) from $t")"; done; }
# A backup that already contains the migration (e.g. CI: everything is migrated) is first rolled back to the "before" state.
if [ "$(P -tAc "select count(*) from _prisma_migrations where migration_name='$MIG'")" = 1 ]; then
  P -v ON_ERROR_STOP=1 -1 -f /tmp/down.sql >/dev/null 2>&1 && ok "backup already contained $MIG: rolled it back first to get the 'before' state" || { bad "could not roll back the existing migration"; exit 1; }
fi
dump_schema > "$WORK/before.sql"; counts > "$WORK/before.counts"; ids_before=$(P -tAc "select md5(string_agg(id::text, ',' order by id::text)) from (select id from reports union all select id from evidence union all select id from users) x")

P -v ON_ERROR_STOP=1 -1 -f /tmp/up.sql >"$WORK/up.log" 2>&1 && ok "migration $MIG applied to the copy of the data" || { bad "migration failed: $(tail -3 "$WORK/up.log" | tr '\n' ' ')"; exit 1; }
dump_schema > "$WORK/during.sql"
[ "$(counts)" = "$(cat "$WORK/before.counts")" ] && ok "no row was added/lost by the migration" || bad "row counts changed while migrating"
[ "$(P -tAc "select md5(string_agg(id::text, ',' order by id::text)) from (select id from reports union all select id from evidence union all select id from users) x")" = "$ids_before" ] && ok "all existing identifiers unchanged after the migration" || bad "identifiers changed!"
cmp -s "$WORK/before.sql" "$WORK/during.sql" && bad "migration changed nothing?" || ok "schema differs after the migration (as expected)"

P -v ON_ERROR_STOP=1 -1 -f /tmp/down.sql >"$WORK/down.log" 2>&1 && ok "rollback script applied" || { bad "rollback failed: $(tail -3 "$WORK/down.log" | tr '\n' ' ')"; exit 1; }
dump_schema > "$WORK/after.sql"
if cmp -s "$WORK/before.sql" "$WORK/after.sql"; then ok "schema after rollback is IDENTICAL to the schema before the migration"; else bad "schema differs after rollback:"; diff "$WORK/before.sql" "$WORK/after.sql" | head -20; fi
[ "$(counts)" = "$(cat "$WORK/before.counts")" ] && ok "row counts identical after rollback" || bad "row counts changed after rollback"
[ "$(P -tAc "select count(*) from _prisma_migrations where migration_name='$MIG'")" = 0 ] && ok "migration record removed" || bad "migration record still present"
echo; [ "$fail" = 0 ] && echo "Result: rollback verified" || echo "Result: FAILED"; exit $fail
