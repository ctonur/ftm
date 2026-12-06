#!/usr/bin/env bash
# Creates a throw-away .env for CI (or a first local run): every CHANGE_ME in .env.example becomes a fresh random value.
#   scripts/ci-env.sh [target-file]     default: ./.env  (refuses to overwrite an existing file)
# The generated secrets exist only in that file and in the runner's environment; nothing is committed.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=${1:-$ROOT/.env}
[ ! -e "$OUT" ] || { echo "error: $OUT already exists – refusing to overwrite" >&2; exit 1; }
umask 077
while IFS= read -r line; do
  if [[ "$line" =~ ^([A-Z0-9_]+)=CHANGE_ME$ ]]; then echo "${BASH_REMATCH[1]}=$(openssl rand -hex 24)"; else echo "$line"; fi
done < "$ROOT/.env.example" > "$OUT"
if grep -Eq '^[A-Z_0-9]+=CHANGE_ME$' "$OUT"; then echo "error: placeholders left in $OUT" >&2; exit 1; fi
echo "wrote $OUT ($(grep -c '=' "$OUT") settings, all secrets random)"
