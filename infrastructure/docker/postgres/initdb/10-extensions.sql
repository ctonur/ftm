-- Trafik Gözü – database bootstrap (runs only on first initialisation of the data volume).
-- Schema/tables are NOT created here; they will be managed by API migrations (Phase 2+).

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid(), digest() for evidence hashing
CREATE EXTENSION IF NOT EXISTS citext;     -- case-insensitive e-mail columns
