-- Rollback of migration 20261206100000_phase6_gps_time. NOT applied by Prisma (lives outside prisma/migrations).
-- Run it in ONE transaction against the application database:
--   psql -v ON_ERROR_STOP=1 -1 -f prisma/rollbacks/20261206100000_phase6_gps_time.down.sql
-- Data impact: only the values written to the NEW columns (permission_status, permission_accuracy, fix_kind, device_fix_distance_m,
-- device_timezone, clock_skew_sec, metadata_captured_at, metadata_captured_utc_offset_min, metadata_time_source) are lost.
-- All other data and every identifier stay as they are. Dropping a column drops the CHECK constraints that reference only it;
-- the cross-field constraints are dropped explicitly first so the order does not matter. Verified by scripts/verify-migration-rollback.sh.
-- Deployment order when rolling back: the mobile app that sends the new fields must not be in use (the API rejects unknown fields once rolled back).

ALTER TABLE "evidence"
  DROP CONSTRAINT IF EXISTS "evidence_metadata_offset_chk",
  DROP CONSTRAINT IF EXISTS "evidence_metadata_time_source_chk";
ALTER TABLE "evidence"
  DROP COLUMN IF EXISTS "metadata_captured_at",
  DROP COLUMN IF EXISTS "metadata_captured_utc_offset_min",
  DROP COLUMN IF EXISTS "metadata_time_source";

ALTER TABLE "reports"
  DROP CONSTRAINT IF EXISTS "reports_device_timezone_chk",
  DROP CONSTRAINT IF EXISTS "reports_clock_skew_chk";
ALTER TABLE "reports"
  DROP COLUMN IF EXISTS "device_timezone",
  DROP COLUMN IF EXISTS "clock_skew_sec";

ALTER TABLE "locations"
  DROP CONSTRAINT IF EXISTS "locations_device_fix_source_chk",
  DROP CONSTRAINT IF EXISTS "locations_fix_kind_source_chk",
  DROP CONSTRAINT IF EXISTS "locations_gps_needs_permission_chk",
  DROP CONSTRAINT IF EXISTS "locations_permission_consistency_chk",
  DROP CONSTRAINT IF EXISTS "locations_device_fix_distance_chk",
  DROP CONSTRAINT IF EXISTS "locations_fix_kind_chk",
  DROP CONSTRAINT IF EXISTS "locations_permission_accuracy_chk",
  DROP CONSTRAINT IF EXISTS "locations_permission_status_chk";
ALTER TABLE "locations"
  DROP COLUMN IF EXISTS "permission_status",
  DROP COLUMN IF EXISTS "permission_accuracy",
  DROP COLUMN IF EXISTS "fix_kind",
  DROP COLUMN IF EXISTS "device_fix_distance_m";

-- tell Prisma the migration is not applied any more
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261206100000_phase6_gps_time';
