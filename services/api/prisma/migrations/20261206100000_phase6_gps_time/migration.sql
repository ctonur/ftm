-- Phase 6 (GPS, date and time metadata; TG-0029, field dictionary: docs/location/gps-and-time.md section 6).
-- ADDITIVE and NON-DESTRUCTIVE (docs/phases/phase-6-gps-time.md section 2 rule 10): only NULLABLE columns without defaults (metadata-only
-- change in PostgreSQL, no table rewrite) and CHECK constraints. NULL = "unknown / not recorded" (old client, old row); nothing is back-filled.
-- No `ALTER TYPE ... ADD VALUE` (cannot be rolled back): enum-like values are VARCHAR + CHECK, so adding a value later is just a new CHECK.
-- Rollback: prisma/rollbacks/20261206100000_phase6_gps_time.down.sql (verified by scripts/verify-migration-rollback.sh).

-- locations: client claims (permission, accuracy authorisation, fix kind) and ONE server-measured value.
-- The manual-vs-device-fix distance is stored; the device point used to compute it is NOT (Karar 5, data minimisation).
ALTER TABLE "locations"
  ADD COLUMN "permission_status" VARCHAR(16),
  ADD COLUMN "permission_accuracy" VARCHAR(16),
  ADD COLUMN "fix_kind" VARCHAR(16),
  ADD COLUMN "device_fix_distance_m" INTEGER;

ALTER TABLE "locations"
  ADD CONSTRAINT "locations_permission_status_chk" CHECK ("permission_status" IS NULL OR "permission_status" IN ('granted', 'denied', 'undetermined')),
  ADD CONSTRAINT "locations_permission_accuracy_chk" CHECK ("permission_accuracy" IS NULL OR "permission_accuracy" IN ('precise', 'approximate', 'unknown')),
  ADD CONSTRAINT "locations_fix_kind_chk" CHECK ("fix_kind" IS NULL OR "fix_kind" IN ('fresh', 'last_known')),
  -- half of the Earth's circumference on the WGS-84 spheroid is about 20 040 km: nothing larger can be a distance on the geography type
  ADD CONSTRAINT "locations_device_fix_distance_chk" CHECK ("device_fix_distance_m" IS NULL OR "device_fix_distance_m" BETWEEN 0 AND 20040000),
  -- Cross-field rules mirror the API validation (400 VALIDATION_FAILED); the database refuses what the API would never write.
  -- an accuracy authorisation only makes sense when the permission was granted ('unknown' = reported, platform did not say)
  ADD CONSTRAINT "locations_permission_consistency_chk" CHECK ("permission_accuracy" IS NULL OR "permission_accuracy" = 'unknown' OR "permission_status" = 'granted'),
  -- a GPS fix cannot exist without a granted permission
  ADD CONSTRAINT "locations_gps_needs_permission_chk" CHECK ("source" <> 'DEVICE_GPS' OR "permission_status" IS NULL OR "permission_status" = 'granted'),
  -- fix kind (fresh / last known) is a property of a device fix only
  ADD CONSTRAINT "locations_fix_kind_source_chk" CHECK ("fix_kind" IS NULL OR "source" = 'DEVICE_GPS'),
  -- a distance to the device fix exists only for manual points
  ADD CONSTRAINT "locations_device_fix_source_chk" CHECK ("device_fix_distance_m" IS NULL OR "source" = 'MANUAL');

-- reports: device time zone (IANA, supplementary: the UTC offset stays the primary record) and the server-measured clock skew.
ALTER TABLE "reports"
  ADD COLUMN "device_timezone" VARCHAR(64),
  ADD COLUMN "clock_skew_sec" INTEGER;

ALTER TABLE "reports"
  ADD CONSTRAINT "reports_device_timezone_chk" CHECK ("device_timezone" IS NULL OR "device_timezone" ~ '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$'),
  -- plus/minus 10 years in seconds; the API clamps larger values to the boundary
  ADD CONSTRAINT "reports_clock_skew_chk" CHECK ("clock_skew_sec" IS NULL OR "clock_skew_sec" BETWEEN -315360000 AND 315360000);

-- evidence: what the VERIFIED ORIGINAL FILE says about its capture time (EXIF / QuickTime). Filled by the server (TG-0031); a claim of the
-- file, not proof of the scene. The fingerprint-immutability trigger (evidence_guard_verified) does not cover these columns.
ALTER TABLE "evidence"
  ADD COLUMN "metadata_captured_at" TIMESTAMPTZ(3),
  ADD COLUMN "metadata_captured_utc_offset_min" SMALLINT,
  ADD COLUMN "metadata_time_source" VARCHAR(16);

ALTER TABLE "evidence"
  ADD CONSTRAINT "evidence_metadata_offset_chk" CHECK ("metadata_captured_utc_offset_min" IS NULL OR "metadata_captured_utc_offset_min" BETWEEN -840 AND 840),
  ADD CONSTRAINT "evidence_metadata_time_source_chk" CHECK ("metadata_time_source" IS NULL OR "metadata_time_source" IN ('exif_original', 'quicktime_mvhd', 'none'));
