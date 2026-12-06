#!/usr/bin/env bash
# Restores a backup made by scripts/backup.sh into a THROWAWAY environment (separate PostgreSQL
# container without network and without volumes) and verifies it. Nothing in the running stack is touched.
#
#   scripts/restore-verify.sh backups/<timestamp>.tar.enc     (needs BACKUP_PASSPHRASE)
#   scripts/restore-verify.sh backups/<timestamp>             (unencrypted directory)
#
# Checks: archive checksum, per-file checksums, pg_restore with --exit-on-error (which also proves every
# foreign key), migration count, row counts vs. manifest, PostGIS + spatial index + spatial query, all
# constraints validated, audit triggers present, Keycloak database restored, and – the important one –
# every uploaded evidence row has an object in the backup whose SHA-256 equals the hash stored in the database.
# Exit code 0 only if every check passed.
set -uo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
_PP=${BACKUP_PASSPHRASE-} # a passphrase given in the environment wins over .env
set -a; . ./.env; set +a
[ -z "$_PP" ] || BACKUP_PASSPHRASE=$_PP
ENGINE=${CONTAINER_ENGINE:-$(command -v docker >/dev/null 2>&1 && echo docker || echo podman)}
SRC=${1:?usage: restore-verify.sh <backup.tar.enc|backup-dir>}
IMAGE=${RESTORE_VERIFY_IMAGE:-trafik-gozu/postgres-postgis:17-3}
NAME="tg-restore-verify-$$"
WORK=$(mktemp -d)
chmod 700 "$WORK"
pass=0; fail=0
ok()  { echo "  ✓ $*"; pass=$((pass+1)); }
bad() { echo "  ✗ $*"; fail=$((fail+1)); }
sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
cleanup() { "$ENGINE" rm -f "$NAME" >/dev/null 2>&1; rm -rf "$WORK"; }
trap cleanup EXIT

echo "▶ unpack"
if [[ "$SRC" == *.tar.enc ]]; then
  [ -n "${BACKUP_PASSPHRASE:-}" ] || { echo "error: BACKUP_PASSPHRASE is not set"; exit 2; }
  if [ -f "$SRC.sha256" ]; then
    ( cd "$(dirname "$SRC")" && sha256 -c "$(basename "$SRC").sha256" >/dev/null 2>&1 ) && ok "archive checksum matches" || bad "archive checksum does NOT match"
  else
    bad "no .sha256 file next to the archive"
  fi
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:BACKUP_PASSPHRASE -in "$SRC" | tar -x -C "$WORK" 2>/dev/null \
    && ok "archive decrypted (wrong passphrase or damage would fail here)" || { bad "decryption failed"; exit 1; }
  DIR=$(find "$WORK" -mindepth 1 -maxdepth 1 -type d | head -1)
else
  DIR=$(cd "$SRC" && pwd)
fi
[ -f "$DIR/manifest.json" ] || { echo "error: manifest.json missing"; exit 1; }

( cd "$DIR" && sha256 -c SHA256SUMS >/dev/null 2>&1 ) && ok "all files match SHA256SUMS" || bad "file checksum mismatch inside the backup"
M() { python3 -c "import json;m=json.load(open('$DIR/manifest.json'));print($1)"; }

echo "▶ throwaway PostgreSQL ($IMAGE, no network, no volume)"
"$ENGINE" run -d --name "$NAME" --network none -e POSTGRES_USER="$POSTGRES_USER" -e POSTGRES_PASSWORD=restore-verify-only \
  -e POSTGRES_DB=postgres "$IMAGE" >/dev/null || { echo "cannot start $IMAGE"; exit 1; }
for _ in $(seq 1 60); do "$ENGINE" exec "$NAME" pg_isready -U "$POSTGRES_USER" -d postgres >/dev/null 2>&1 && break; sleep 1; done
psql_r() { "$ENGINE" exec "$NAME" psql -U "$POSTGRES_USER" -d "${2:-$POSTGRES_DB}" -tAc "$1"; }
sleep 2 # the image restarts once after init scripts

echo "▶ restore"
"$ENGINE" cp "$DIR/postgres-globals.sql" "$NAME:/tmp/globals.sql"
"$ENGINE" exec "$NAME" psql -U "$POSTGRES_USER" -d postgres -q -f /tmp/globals.sql >/dev/null 2>&1 # existing bootstrap role may "already exist": fine
for db in "$POSTGRES_DB" keycloak; do
  f=postgres-app.dump; [ "$db" = keycloak ] && f=postgres-keycloak.dump
  "$ENGINE" exec "$NAME" psql -U "$POSTGRES_USER" -d postgres -qc "CREATE DATABASE \"$db\"" >/dev/null
  "$ENGINE" cp "$DIR/$f" "$NAME:/tmp/$f"
  if "$ENGINE" exec "$NAME" pg_restore -U "$POSTGRES_USER" -d "$db" --exit-on-error "/tmp/$f" >"$WORK/restore-$db.log" 2>&1; then
    ok "pg_restore of '$db' completed without errors (foreign keys and constraints re-created)"
  else
    bad "pg_restore of '$db' failed: $(head -3 "$WORK/restore-$db.log" | tr '\n' ' ')"
  fi
done

echo "▶ database checks"
[ "$(psql_r "select count(*) from _prisma_migrations where finished_at is not null and rolled_back_at is null")" = "$(M "m['migrations']")" ] \
  && ok "applied migrations equal the manifest ($(M "m['migrations']"), last: $(M "m['lastMigration']"))" || bad "migration count differs from the manifest"
rows_ok=1
for t in $(M "' '.join(m['rowCounts'])"); do
  [ "$(psql_r "select count(*) from $t")" = "$(M "m['rowCounts']['$t']")" ] || { rows_ok=0; echo "      row count differs: $t"; }
done
[ "$rows_ok" = 1 ] && ok "row counts of all $(M "len(m['rowCounts'])") tables equal the manifest" || bad "row counts differ from the manifest"
[ "$(psql_r "select count(*) from pg_constraint where not convalidated")" = 0 ] && ok "all constraints validated" || bad "unvalidated constraints exist"
[ "$(psql_r "select count(*) from pg_trigger where tgname in ('audit_logs_no_update','audit_logs_no_truncate') and not tgisinternal")" -ge 2 ] \
  && ok "audit append-only triggers restored" || bad "audit triggers missing"
psql_r "select postgis_version()" >/dev/null 2>&1 && ok "PostGIS available ($(psql_r "select postgis_lib_version()"))" || bad "PostGIS missing"
[ "$(psql_r "select count(*) from pg_indexes where indexname='locations_point_idx' and indexdef ilike '%gist%'")" = 1 ] && ok "spatial GiST index restored" || bad "spatial index missing"
n_loc=$(psql_r "select count(*) from locations")
[ "$(psql_r "select count(*) from locations where ST_DWithin(point, ST_SetSRID(ST_MakePoint(ST_X(point::geometry), ST_Y(point::geometry)),4326)::geography, 1)")" = "$n_loc" ] \
  && ok "spatial query works on all $n_loc restored locations" || bad "spatial query result differs"
[ "$(psql_r "select count(*) from user_entity" keycloak)" = "$(M "m['keycloakUsers']")" ] && ok "Keycloak database restored ($(M "m['keycloakUsers']") users)" || bad "Keycloak user count differs"

echo "▶ evidence objects vs. database"
psql_r "select e.storage_key, e.server_sha256 from evidence e join reports r on r.id = e.report_id where e.status='UPLOADED' and r.deleted_at is null" | tr '|' '\t' > "$WORK/evidence.tsv"
B=${MINIO_EVIDENCE_BUCKET:-tg-evidence}
result=$(python3 - "$DIR/minio/$B" "$WORK/evidence.tsv" <<'EOF'
import hashlib, os, sys
root, tsv = sys.argv[1], sys.argv[2]
rows = [l.rstrip('\n').split('\t') for l in open(tsv) if l.strip()]
missing = mismatched = 0
for key, expected in rows:
    p = os.path.join(root, key)
    if not os.path.isfile(p): missing += 1; continue
    if hashlib.sha256(open(p, 'rb').read()).hexdigest() != expected: mismatched += 1
known = {k for k, _ in rows}
files = [os.path.relpath(os.path.join(d, f), root) for d, _, fs in os.walk(root) for f in fs] if os.path.isdir(root) else []
orphans = sum(1 for f in files if f not in known and not f.startswith('_'))
print(len(rows), missing, mismatched, orphans)
EOF
)
read -r n_rows n_missing n_mismatch n_orphans <<<"$result"
echo "      uploaded evidence rows (active reports): $n_rows, objects missing: $n_missing, hash mismatches: $n_mismatch, objects without a row: $n_orphans"
[ "${n_missing:-1}" = 0 ] && [ "${n_mismatch:-1}" = 0 ] && ok "every uploaded evidence row has an object whose SHA-256 equals the stored server hash" || bad "evidence objects and database disagree"
[ "${n_orphans:-1}" = 0 ] && ok "no orphan objects in the backup" || bad "$n_orphans object(s) without a database row"
[ "${n_rows:-0}" -gt 0 ] || echo "      (note: no uploaded evidence in this backup – the object check proved nothing)"

echo
echo "Result: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
