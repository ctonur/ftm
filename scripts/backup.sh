#!/usr/bin/env bash
# Trafik Gözü – backup of the running Compose stack (docs/database/backup-restore.md).
#
#   scripts/backup.sh [--no-repo]
#
# Creates  $BACKUP_DIR/<UTC timestamp>/  (default ./backups, git-ignored) containing
#   postgres-app.dump        pg_dump -Fc of the application database
#   postgres-keycloak.dump   pg_dump -Fc of the Keycloak database (realm, users, sessions)
#   postgres-globals.sql     roles (pg_dumpall --globals-only; contains password HASHES)
#   minio/<bucket>/…         ORIGINAL evidence + derived thumbnails (current object versions)
#   minio-versions.tsv       every object version (key, version id, size, etag, delete marker)
#   repo-snapshot.tgz        source tree without node_modules/build output and WITHOUT secrets (.env, *.pem, *.key); no git history exists yet
#   manifest.json            what was backed up, row counts, applied migrations
#   SHA256SUMS               checksum of every file above
# and, when BACKUP_PASSPHRASE is set, packs everything into <dir>.tar.enc (AES-256-CBC, PBKDF2,
# 600 000 iterations) and removes the plaintext directory. Staging uploads are NOT backed up (ephemeral).
# Backups contain personal data (reports, evidence, user e-mail addresses): store them encrypted,
# access-controlled and off the host. Verify with: scripts/restore-verify.sh <backup>
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
_PP=${BACKUP_PASSPHRASE-} # a passphrase given in the environment wins over .env
set -a; . ./.env; set +a
[ -z "$_PP" ] || BACKUP_PASSPHRASE=$_PP
ENGINE=${CONTAINER_ENGINE:-$(command -v docker >/dev/null 2>&1 && echo docker || echo podman)}
WITH_REPO=1; [ "${1:-}" = "--no-repo" ] && WITH_REPO=0

B=${MINIO_EVIDENCE_BUCKET:-tg-evidence}
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
OUT_ROOT=${BACKUP_DIR:-$ROOT/backups}
OUT="$OUT_ROOT/$STAMP"
umask 077
mkdir -p "$OUT/minio"

sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
psql_q() { "$ENGINE" exec tg-postgres psql -U "$POSTGRES_USER" -d "${2:-$POSTGRES_DB}" -tAc "$1"; }
mc_sh() { "$ENGINE" exec -e MC_CONFIG_DIR=/tmp/.mc-backup tg-minio bash -c 'mc alias set v http://localhost:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null && '"$1"; }

for c in tg-postgres tg-minio; do
  [ "$("$ENGINE" inspect -f '{{.State.Health.Status}}' "$c" 2>/dev/null)" = healthy ] || { echo "error: $c is not running/healthy"; exit 1; }
done
echo "▶ backup $STAMP → $OUT"

echo "  • PostgreSQL (application database, Keycloak database, roles)"
"$ENGINE" exec tg-postgres pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc > "$OUT/postgres-app.dump"
"$ENGINE" exec tg-postgres pg_dump -U "$POSTGRES_USER" -d keycloak -Fc > "$OUT/postgres-keycloak.dump"
"$ENGINE" exec tg-postgres pg_dumpall -U "$POSTGRES_USER" --globals-only > "$OUT/postgres-globals.sql"

echo "  • MinIO ($B, $B-derived)"
mc_sh "rm -rf /tmp/bk && mkdir -p /tmp/bk && for b in $B $B-derived; do mc mirror --quiet v/\$b /tmp/bk/\$b; done"
"$ENGINE" cp tg-minio:/tmp/bk/. "$OUT/minio/"
mc_sh "rm -rf /tmp/bk"
: > "$OUT/minio-versions.tsv"
for b in "$B" "$B-derived"; do
  mc_sh "mc ls --recursive --versions --json v/$b" | python3 -c "
import json,sys
for l in sys.stdin:
    o=json.loads(l)
    if o.get('status')!='success': continue
    print('\t'.join(['$b',o['key'],o.get('versionID',''),str(o.get('size',0)),o.get('etag',''),str(bool(o.get('isDeleteMarker',False))).lower()]))" >> "$OUT/minio-versions.tsv"
done

if [ "$WITH_REPO" = 1 ]; then
  echo "  • repository snapshot"
  COPYFILE_DISABLE=1 tar -czf "$OUT/repo-snapshot.tgz" --exclude='node_modules' --exclude='coverage' --exclude='dist' --exclude='generated' \
    --exclude='.expo' --exclude='backups' --exclude='artifacts' --exclude='.git' \
    --exclude='.env' --exclude='.env.local' --exclude='*.pem' --exclude='*.key' -C "$ROOT" .   # secrets never travel inside a backup
fi

echo "  • manifest and checksums"
python3 - "$OUT" <<EOF
import json, subprocess, sys, datetime
def q(sql, db=None):
    cmd = ["$ENGINE","exec","tg-postgres","psql","-U","$POSTGRES_USER","-d",db or "$POSTGRES_DB","-tAc",sql]
    return subprocess.check_output(cmd, text=True).strip()
tables = ["users","reports","locations","evidence","evidence_uploads","evidence_derivatives","report_status_history","audit_logs","violation_categories"]
m = {
  "createdAtUtc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
  "postgresVersion": q("show server_version"),
  "applicationDatabase": "$POSTGRES_DB",
  "migrations": q("select count(*) from _prisma_migrations where finished_at is not null and rolled_back_at is null"),
  "lastMigration": q("select migration_name from _prisma_migrations where finished_at is not null order by finished_at desc limit 1"),
  "rowCounts": {t: int(q(f"select count(*) from {t}")) for t in tables},
  "uploadedEvidenceWithHash": int(q("select count(*) from evidence where status='UPLOADED' and server_sha256 is not null")),
  "keycloakUsers": int(q("select count(*) from user_entity", "keycloak")),
  "buckets": ["$B", "$B-derived"],
  "repoSnapshot": $WITH_REPO == 1,
  "stagingBucketIncluded": False,
  "notes": "Only current object versions are mirrored; every version is listed in minio-versions.tsv."
}
json.dump(m, open(sys.argv[1] + "/manifest.json", "w"), indent=2)
EOF
( cd "$OUT" && find . -type f ! -name SHA256SUMS | sort | while read -r f; do sha256 "$f"; done > SHA256SUMS )
files=$(wc -l < "$OUT/SHA256SUMS" | tr -d ' ')

if [ -n "${BACKUP_PASSPHRASE:-}" ] && [ "$BACKUP_PASSPHRASE" != "CHANGE_ME" ]; then
  echo "  • encrypting (AES-256-CBC + PBKDF2)"
  COPYFILE_DISABLE=1 tar -cf - -C "$OUT_ROOT" "$STAMP" | openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass env:BACKUP_PASSPHRASE -out "$OUT.tar.enc"
  rm -rf "$OUT"
  ( cd "$OUT_ROOT" && sha256 "$STAMP.tar.enc" > "$STAMP.tar.enc.sha256" )
  echo "✓ encrypted backup: $OUT.tar.enc ($(du -h "$OUT.tar.enc" | cut -f1), $files files inside)"
else
  echo "⚠ BACKUP_PASSPHRASE not set – backup left UNENCRYPTED in $OUT ($files files). Do not store it like this."
fi
