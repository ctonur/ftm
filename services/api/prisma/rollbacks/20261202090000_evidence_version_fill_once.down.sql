-- Rollback of 20261202090000_evidence_version_fill_once: restores the stricter function of 20261201120000 (storage_version_id always
-- immutable, even from NULL). Run: psql -v ON_ERROR_STOP=1 -1 -f <this file>. Values already filled stay (they are plain data).
CREATE OR REPLACE FUNCTION "evidence_guard_verified"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD."status" = 'UPLOADED' AND (
         NEW."sha256" IS DISTINCT FROM OLD."sha256" OR NEW."server_sha256" IS DISTINCT FROM OLD."server_sha256" OR
         NEW."storage_key" IS DISTINCT FROM OLD."storage_key" OR NEW."storage_version_id" IS DISTINCT FROM OLD."storage_version_id" OR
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
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261202090000_evidence_version_fill_once';
