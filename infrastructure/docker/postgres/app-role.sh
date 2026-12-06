#!/usr/bin/env bash
# Idempotent least-privilege runtime role for the API (ADR-0012). One-shot `db-roles` job, runs after the
# migrations on every `up` (also after every new migration, because grants are explicit, not default privileges).
#
# POSTGRES_USER stays the schema OWNER / migration role (it is a superuser in this bootstrap setup and is only
# used by the short-lived api-migrate and db-roles jobs). The long-running API connects as POSTGRES_API_USER:
# no superuser, no DDL, DML only where the application needs it, append-only audit log, statement timeouts.
set -euo pipefail
export PGHOST=${PGHOST:-postgres} PGUSER="$POSTGRES_USER" PGPASSWORD="$POSTGRES_PASSWORD" PGDATABASE="${TARGET_DB:-$POSTGRES_DB}"
HERE=$(cd "$(dirname "$0")" && pwd)

psql -v ON_ERROR_STOP=1 -q -v app_user="$POSTGRES_API_USER" -v app_pw="$POSTGRES_API_PASSWORD" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', :'app_user')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_user') \gexec
SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', :'app_user', :'app_pw') \gexec
-- Protect the shared pool: a runaway query or a forgotten transaction must not hold connections for long.
SELECT format('ALTER ROLE %I SET statement_timeout = %L', :'app_user', '30s') \gexec
SELECT format('ALTER ROLE %I SET lock_timeout = %L', :'app_user', '10s') \gexec
SELECT format('ALTER ROLE %I SET idle_in_transaction_session_timeout = %L', :'app_user', '60s') \gexec
SQL
psql -v ON_ERROR_STOP=1 -q -v app_user="$POSTGRES_API_USER" -f "$HERE/app-role-grants.sql"
echo "[db-roles] role '$POSTGRES_API_USER' ready on database '$PGDATABASE' (not superuser; DML only; audit log append-only)"
