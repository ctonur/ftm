-- Rollback of migration 20261201120000_pre_phase7_hardening. NOT applied by Prisma (lives outside prisma/migrations).
-- Run it in ONE transaction against the application database:
--   psql -v ON_ERROR_STOP=1 -1 -f prisma/rollbacks/20261201120000_pre_phase7_hardening.down.sql
-- Data impact: only the values written to the NEW columns (width/height/fps, UTC offsets, location source/capture time/
-- mock flag) are lost. All other data, and every identifier, stays as it is. Rows created while the migration was applied
-- keep their UUIDv7 ids (they are valid UUIDs). Verified by scripts/verify-migration-rollback.sh.

-- triggers and functions
DROP TRIGGER IF EXISTS "report_status_history_no_update" ON "report_status_history";
DROP FUNCTION IF EXISTS "report_status_history_block_update"();
DROP TRIGGER IF EXISTS "evidence_immutable_fingerprint" ON "evidence";
DROP FUNCTION IF EXISTS "evidence_guard_verified"();
DROP TRIGGER IF EXISTS "reports_no_hard_delete" ON "reports";
DROP FUNCTION IF EXISTS "reports_guard_hard_delete"();
DROP FUNCTION IF EXISTS "tg_hard_delete_allowed"();

-- constraints
ALTER TABLE "reports" DROP CONSTRAINT IF EXISTS "reports_draft_not_submitted_chk", DROP CONSTRAINT IF EXISTS "reports_incident_offset_chk";
ALTER TABLE "locations" DROP CONSTRAINT IF EXISTS "locations_range_chk";
DROP FUNCTION IF EXISTS "tg_point"(double precision, double precision);
ALTER TABLE "evidence" DROP CONSTRAINT IF EXISTS "evidence_media_dims_chk", DROP CONSTRAINT IF EXISTS "evidence_captured_offset_chk";

-- indexes
DROP INDEX IF EXISTS "report_status_history_changed_by_idx";
DROP INDEX IF EXISTS "evidence_uploads_created_by_idx";
DROP INDEX IF EXISTS "evidence_uploads_status_expires_at_idx";
DROP INDEX IF EXISTS "evidence_report_id_sha256_key";
DROP INDEX IF EXISTS "evidence_processing_status_uploaded_at_idx";
DROP INDEX IF EXISTS "audit_logs_actor_id_created_at_idx";

-- columns
ALTER TABLE "evidence" DROP COLUMN IF EXISTS "width", DROP COLUMN IF EXISTS "height", DROP COLUMN IF EXISTS "fps", DROP COLUMN IF EXISTS "captured_utc_offset_min";
ALTER TABLE "locations" DROP COLUMN IF EXISTS "source", DROP COLUMN IF EXISTS "captured_at", DROP COLUMN IF EXISTS "mock_provider_detected";
DROP TYPE IF EXISTS "location_source";
ALTER TABLE "reports" DROP COLUMN IF EXISTS "incident_utc_offset_min";

-- identifiers: back to random UUIDv4 for new rows
ALTER TABLE "users" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "locations" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "reports" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "evidence" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "evidence_uploads" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "evidence_derivatives" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "report_status_history" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "audit_logs" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
DROP FUNCTION IF EXISTS "uuid_generate_v7"();

-- tell Prisma the migration is not applied any more
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261201120000_pre_phase7_hardening';
