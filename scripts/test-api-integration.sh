#!/usr/bin/env bash
# Runs the API integration tests against a dedicated `<POSTGRES_DB>_test` database in the
# local Compose Postgres. The test DB is wiped and re-migrated on every run; the dev
# database is never touched.
#
# Two modes:
#   * host (default): needs Postgres reachable on 127.0.0.1:${POSTGRES_HOST_PORT}
#                     -> run `DEV_PORTS=1 scripts/compose.sh up -d` first.
#   * TEST_DATABASE_URL already set: used as-is (e.g. CI service container).
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
ENGINE=${CONTAINER_ENGINE:-$(command -v docker >/dev/null 2>&1 && echo docker || echo podman)}

if [ -z "${TEST_DATABASE_URL:-}" ]; then
  set -a; . "$ROOT/.env"; set +a
  TEST_DB="${POSTGRES_DB}_test"
  PORT=${POSTGRES_HOST_PORT:-5432}

  if ! (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; then
    echo "error: Postgres is not reachable on 127.0.0.1:$PORT." >&2
    echo "       Start it with host ports:  DEV_PORTS=1 scripts/compose.sh up -d" >&2
    exit 1
  fi

  # Create the test database if missing (inside the container; no host psql needed).
  if ! "$ENGINE" exec tg-postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc \
       "SELECT 1 FROM pg_database WHERE datname = '$TEST_DB'" | grep -q 1; then
    "$ENGINE" exec tg-postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -qc "CREATE DATABASE \"$TEST_DB\""
    echo "created database $TEST_DB"
  fi

  ENC_PW=$(node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$POSTGRES_PASSWORD")
  export TEST_DATABASE_URL="postgresql://${POSTGRES_USER}:${ENC_PW}@127.0.0.1:${PORT}/${TEST_DB}"
fi

# Real-Keycloak end-to-end tests (test/auth-keycloak.int-spec.ts). Keycloak publishes its port on
# loopback by default, so it is reachable from the host without DEV_PORTS.
if [ -z "${KC_TEST_BASE_URL:-}" ] && [ -f "$ROOT/.env" ]; then
  set -a; . "$ROOT/.env"; set +a
  export KC_TEST_BASE_URL="http://127.0.0.1:${KC_HOST_PORT:-8180}"
  export KC_TEST_PUBLIC_URL="${KC_PUBLIC_URL:-http://localhost:8180}"
  export KC_TEST_CITIZEN_PASSWORD KC_TEST_REVIEWER_PASSWORD KC_TEST_ADMIN_PASSWORD GOOGLE_CLIENT_ID
fi

# Evidence storage: the dedicated, versioned test bucket via MinIO's loopback port (DEV_PORTS=1),
# accessed with the least-privilege API user – exactly like the API container.
if [ -z "${TEST_STORAGE_ENDPOINT:-}" ] && [ -f "$ROOT/.env" ]; then
  set -a; . "$ROOT/.env"; set +a
  export TEST_STORAGE_ENDPOINT="http://127.0.0.1:${MINIO_API_HOST_PORT:-9000}"
  export TEST_STORAGE_BUCKET="${MINIO_EVIDENCE_BUCKET:-tg-evidence}-test"
  export TEST_STORAGE_ACCESS_KEY="$MINIO_API_USER" TEST_STORAGE_SECRET_KEY="$MINIO_API_PASSWORD"
  # Direct uploads: URLs are signed for the storage gateway (published on loopback like Keycloak).
  export TEST_STORAGE_PUBLIC_ENDPOINT="http://127.0.0.1:${STORAGE_GATEWAY_HOST_PORT:-9100}"
  export TEST_STORAGE_PRESIGN_ACCESS_KEY="$MINIO_PRESIGN_USER" TEST_STORAGE_PRESIGN_SECRET_KEY="$MINIO_PRESIGN_PASSWORD"
fi

cd "$ROOT/services/api"
exec npm run -s test:integration -- "$@"
