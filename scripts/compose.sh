#!/usr/bin/env sh
# Engine-agnostic Compose wrapper: uses Docker if available, otherwise Podman.
# Override with CONTAINER_ENGINE=docker|podman.
#   scripts/compose.sh up -d
#   DEV_PORTS=1 scripts/compose.sh up -d     # add loopback-only port override
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
COMPOSE_DIR="$ROOT/infrastructure/docker"
ENV_FILE="$ROOT/.env"

if [ ! -f "$ENV_FILE" ]; then
  echo "error: $ENV_FILE not found. Run: cp .env.example .env  (then replace every CHANGE_ME)" >&2
  exit 1
fi
if grep -Eq '^[A-Z_]+=CHANGE_ME$' "$ENV_FILE"; then
  echo "error: .env still contains CHANGE_ME values. Set strong values (e.g. openssl rand -hex 24)." >&2
  exit 1
fi

ENGINE=${CONTAINER_ENGINE:-}
if [ -z "$ENGINE" ]; then
  if command -v docker >/dev/null 2>&1; then ENGINE=docker
  elif command -v podman >/dev/null 2>&1; then ENGINE=podman
  else echo "error: neither docker nor podman found in PATH" >&2; exit 1
  fi
fi

set -- -f "$COMPOSE_DIR/docker-compose.yml" ${DEV_PORTS:+-f "$COMPOSE_DIR/docker-compose.dev-ports.yml"} --env-file "$ENV_FILE" "$@"
exec "$ENGINE" compose "$@"
