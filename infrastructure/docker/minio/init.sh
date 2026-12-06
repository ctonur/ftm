#!/usr/bin/env bash
# Idempotent MinIO setup (one-shot `minio-init` job, runs on every `up`). ADR-0010 + ADR-0011.
#
# Buckets (each also with a "-test" twin for integration tests; all private):
#   <B>           verified ORIGINAL evidence – versioning ON (nothing is ever silently overwritten/lost)
#   <B>-uploads   staging area for direct (presigned) uploads from devices – objects expire after 1 day
#   <B>-derived   thumbnails/previews – kept apart from originals
#
# Users (the API never uses the root credentials):
#   MINIO_API_USER      server-side operations: originals, staging (incl. multipart), derived
#   MINIO_PRESIGN_USER  ONLY signs URLs handed to devices: PUT into staging, GET originals/derived.
#                       A leaked or replayed URL can never list, delete or administer anything.
set -euo pipefail
export MC_CONFIG_DIR=/tmp/.mc
B="${MINIO_EVIDENCE_BUCKET:-tg-evidence}"

for attempt in 1 2 3 4 5 6; do
  mc alias set tg http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null 2>&1 && break
  [ "$attempt" = 6 ] && { echo "[minio-init] cannot reach MinIO"; exit 1; }
  sleep 3
done

cat > /tmp/staging-lifecycle.json <<'EOF'
{ "Rules": [ { "ID": "expire-abandoned-staging", "Status": "Enabled", "Filter": { "Prefix": "uploads/" },
               "Expiration": { "Days": 1 } } ] }
EOF

EVIDENCE_ARNS=() UPLOAD_ARNS=() DERIVED_ARNS=()
for base in "$B" "$B-test"; do
  for bucket in "$base" "$base-uploads" "$base-derived"; do
    mc mb --ignore-existing "tg/$bucket" >/dev/null
    mc anonymous set none "tg/$bucket" >/dev/null
  done
  mc version enable "tg/$base" >/dev/null
  # Abandoned uploads are removed by lifecycle; stale multipart uploads by MinIO itself (24 h default).
  mc ilm import "tg/$base-uploads" < /tmp/staging-lifecycle.json >/dev/null
  echo "[minio-init] buckets ready: $base (private, versioned), $base-uploads (private, 1-day expiry), $base-derived (private)"
  EVIDENCE_ARNS+=("\"arn:aws:s3:::$base\"") UPLOAD_ARNS+=("\"arn:aws:s3:::$base-uploads\"") DERIVED_ARNS+=("\"arn:aws:s3:::$base-derived\"")
done

join() { local IFS=,; echo "$*"; }
objects() { local out=() a; for a in "$@"; do out+=("${a%\"}/*\""); done; join "${out[@]}"; }
ALL_BUCKETS=$(join "${EVIDENCE_ARNS[@]}" "${UPLOAD_ARNS[@]}" "${DERIVED_ARNS[@]}")

apply_policy() { # name file
  mc admin policy remove tg "$1" >/dev/null 2>&1 || true # re-create → always in sync with this file
  mc admin policy create tg "$1" "$2" >/dev/null
}

ensure_user() { # user password policy label
  mc admin user add tg "$1" "$2" >/dev/null
  mc admin policy attach tg "$3" --user "$1" >/dev/null 2>&1 || true
  echo "[minio-init] $4 user '$1' ready (policy $3)"
}

if [ -n "${MINIO_API_USER:-}" ] && [ -n "${MINIO_API_PASSWORD:-}" ]; then
  cat > /tmp/tg-api-policy.json <<EOF
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": ["s3:GetBucketLocation", "s3:ListBucket", "s3:ListBucketMultipartUploads"],
      "Resource": [$ALL_BUCKETS] },
    { "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:GetObjectVersion",
                 "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts"],
      "Resource": [$(objects "${EVIDENCE_ARNS[@]}" "${UPLOAD_ARNS[@]}" "${DERIVED_ARNS[@]}")] }
  ]
}
EOF
  apply_policy tg-api-evidence /tmp/tg-api-policy.json
  ensure_user "$MINIO_API_USER" "$MINIO_API_PASSWORD" tg-api-evidence API
else
  echo "[minio-init] MINIO_API_USER/PASSWORD not set – API storage user not created"
fi

if [ -n "${MINIO_PRESIGN_USER:-}" ] && [ -n "${MINIO_PRESIGN_PASSWORD:-}" ]; then
  cat > /tmp/tg-presign-policy.json <<EOF
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": ["s3:PutObject"], "Resource": [$(objects "${UPLOAD_ARNS[@]}")] },
    { "Effect": "Allow", "Action": ["s3:GetObject", "s3:GetObjectVersion"],
      "Resource": [$(objects "${EVIDENCE_ARNS[@]}" "${DERIVED_ARNS[@]}")] }
  ]
}
EOF
  apply_policy tg-presign /tmp/tg-presign-policy.json
  ensure_user "$MINIO_PRESIGN_USER" "$MINIO_PRESIGN_PASSWORD" tg-presign presign
else
  echo "[minio-init] MINIO_PRESIGN_USER/PASSWORD not set – presign user not created"
fi
echo "[minio-init] done"
