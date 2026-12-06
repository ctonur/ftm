-- Evidence verified before Phase 5 has no storage_version_id (it was never recorded), so its downloads cannot be pinned to the
-- verified object version. The immutability trigger of 20261201120000 also forbade filling that gap. This replaces the function so that
-- a NULL storage_version_id may be set ONCE (backfill: docs/media/evidence-architecture.md); once a value exists it is immutable like
-- the other fingerprint fields. Pure CREATE OR REPLACE – no data is touched.
CREATE OR REPLACE FUNCTION "evidence_guard_verified"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD."status" = 'UPLOADED' AND (
         NEW."sha256" IS DISTINCT FROM OLD."sha256" OR NEW."server_sha256" IS DISTINCT FROM OLD."server_sha256" OR
         NEW."storage_key" IS DISTINCT FROM OLD."storage_key" OR
         (OLD."storage_version_id" IS NOT NULL AND NEW."storage_version_id" IS DISTINCT FROM OLD."storage_version_id") OR
         NEW."size_bytes" IS DISTINCT FROM OLD."size_bytes" OR NEW."mime_type" IS DISTINCT FROM OLD."mime_type" OR
         NEW."report_id" IS DISTINCT FROM OLD."report_id") THEN
      RAISE EXCEPTION 'the fingerprint of verified evidence is immutable' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."status" = 'UPLOADED' AND NOT "tg_hard_delete_allowed"()
     AND EXISTS (SELECT 1 FROM "reports" r WHERE r."id" = OLD."report_id" AND r."status" <> 'DRAFT') THEN
    RAISE EXCEPTION 'verified evidence of a submitted report cannot be deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;
