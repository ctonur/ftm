#!/usr/bin/env bash
# Idempotently creates the Keycloak database and a dedicated least-privilege role in the shared
# PostgreSQL instance (runs as the one-shot `keycloak-db-init` job on every `up`; also keeps the
# role password in sync with KEYCLOAK_DB_PASSWORD). The Trafik Gözü app role is never given to Keycloak.
set -euo pipefail
export PGHOST=postgres PGUSER="$POSTGRES_USER" PGPASSWORD="$POSTGRES_PASSWORD" PGDATABASE="$POSTGRES_DB"

psql -v ON_ERROR_STOP=1 -q -v kcpw="$KEYCLOAK_DB_PASSWORD" <<'SQL'
SELECT 'CREATE ROLE keycloak LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'keycloak') \gexec
ALTER ROLE keycloak WITH LOGIN PASSWORD :'kcpw';
SELECT 'CREATE DATABASE keycloak OWNER keycloak'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'keycloak') \gexec
REVOKE ALL ON DATABASE keycloak FROM PUBLIC;
SQL
echo "[keycloak-db-init] database 'keycloak' and role 'keycloak' ready"
