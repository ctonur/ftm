-- Phase 4: citizen reporting workflow (ADR-0010).
-- HAND-WRITTEN to preserve data. `prisma migrate diff` would DROP and re-create reports.category
-- (losing every category) and recast statuses (failing on renamed values). Verified drift-free
-- against schema.prisma afterwards (integration test "no drift").

-- 1. Status vocabulary (rename in place: existing rows keep their meaning)
ALTER TYPE "report_status" RENAME VALUE 'AI_PRE_SCREENED' TO 'PROCESSING';
ALTER TYPE "report_status" RENAME VALUE 'FORWARDED_TO_AUTHORITY' TO 'APPROVED_FOR_REVIEW';
ALTER TABLE "reports" ALTER COLUMN "status" SET DEFAULT 'DRAFT';

-- 2. Extensible category catalogue
CREATE TABLE "violation_categories" (
    "code" VARCHAR(64) NOT NULL,
    "label_tr" VARCHAR(100) NOT NULL,
    "description_tr" VARCHAR(300),
    "icon" VARCHAR(64),
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 100,
    "min_evidence" INTEGER NOT NULL DEFAULT 1,
    "max_evidence" INTEGER NOT NULL DEFAULT 5,
    "allowed_media_kinds" "media_kind"[] DEFAULT ARRAY['PHOTO', 'VIDEO']::"media_kind"[],
    "max_video_seconds" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "violation_categories_pkey" PRIMARY KEY ("code")
);

-- [manual] integrity of the evidence rules
ALTER TABLE "violation_categories" ADD CONSTRAINT "violation_categories_code_chk" CHECK ("code" ~ '^[a-z][a-z0-9_]{1,63}$');
ALTER TABLE "violation_categories" ADD CONSTRAINT "violation_categories_evidence_chk"
  CHECK ("min_evidence" >= 1 AND "max_evidence" >= "min_evidence" AND "max_evidence" <= 10);
ALTER TABLE "violation_categories" ADD CONSTRAINT "violation_categories_media_chk"
  CHECK ("allowed_media_kinds" IS NOT NULL AND cardinality("allowed_media_kinds") >= 1);

-- Phase 4 scope: only "Yanlış Park" is enabled. The others exist (disabled) so data and
-- future enablement need no code change – flip `enabled` in a later migration.
INSERT INTO "violation_categories"
  ("code", "label_tr", "description_tr", "icon", "enabled", "sort_order", "min_evidence", "max_evidence", "allowed_media_kinds", "max_video_seconds", "updated_at")
VALUES
  ('illegal_parking',         'Yanlış Park',              'Kurallara aykırı park etmiş araçlar',        'car',                        true,  10, 1, 5, ARRAY['PHOTO','VIDEO']::"media_kind"[], 60, now()),
  ('disabled_parking',        'Engelli park yeri ihlali', 'Engelli park alanının işgali',              'accessibility',              false, 20, 1, 5, ARRAY['PHOTO','VIDEO']::"media_kind"[], 60, now()),
  ('red_light',               'Kırmızı ışık ihlali',      'Kırmızı ışıkta geçiş',                      'stop-circle',                false, 30, 1, 3, ARRAY['VIDEO','PHOTO']::"media_kind"[], 60, now()),
  ('wrong_way',               'Ters yön',                 'Trafiğe kapalı yönde ilerleme',             'swap-horizontal',            false, 40, 1, 3, ARRAY['VIDEO','PHOTO']::"media_kind"[], 60, now()),
  ('emergency_lane',          'Emniyet şeridi ihlali',    'Emniyet şeridinin kullanılması',            'medkit',                     false, 50, 1, 3, ARRAY['VIDEO','PHOTO']::"media_kind"[], 60, now()),
  ('mobile_phone',            'Seyir halinde telefon',    'Araç kullanırken telefon kullanımı',        'phone-portrait',             false, 60, 1, 3, ARRAY['PHOTO','VIDEO']::"media_kind"[], 60, now()),
  ('seat_belt',               'Emniyet kemeri',           'Emniyet kemeri takmama',                    'shield-checkmark',           false, 70, 1, 3, ARRAY['PHOTO','VIDEO']::"media_kind"[], 60, now()),
  ('dangerous_overtaking',    'Tehlikeli sollama',        'Yasak veya tehlikeli sollama',              'warning',                    false, 80, 1, 3, ARRAY['VIDEO','PHOTO']::"media_kind"[], 60, now()),
  ('pedestrian_right_of_way', 'Yaya önceliği ihlali',     'Yayaya yol vermeme',                        'walk',                       false, 90, 1, 3, ARRAY['VIDEO','PHOTO']::"media_kind"[], 60, now()),
  ('other',                   'Diğer',                    'Listede olmayan ihlaller',                  'ellipsis-horizontal-circle', false, 99, 1, 5, ARRAY['PHOTO','VIDEO']::"media_kind"[], 60, now());

-- 3. reports.category: enum → catalogue FK, preserving values (ILLEGAL_PARKING → illegal_parking)
DROP INDEX "reports_category_idx";
ALTER TABLE "reports" ALTER COLUMN "category" TYPE VARCHAR(64) USING lower("category"::text);
DROP TYPE "violation_category";
CREATE INDEX "reports_category_idx" ON "reports"("category");
ALTER TABLE "reports" ADD CONSTRAINT "reports_category_fkey"
  FOREIGN KEY ("category") REFERENCES "violation_categories"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 4. Idempotent creation + submission timestamp
ALTER TABLE "reports" ADD COLUMN "client_request_id" UUID, ADD COLUMN "submitted_at" TIMESTAMPTZ(3);
UPDATE "reports" SET "submitted_at" = "created_at" WHERE "status" <> 'DRAFT';
CREATE UNIQUE INDEX "reports_reporter_id_client_request_id_key" ON "reports"("reporter_id", "client_request_id");
-- [manual] a submitted report always has a submission time
ALTER TABLE "reports" ADD CONSTRAINT "reports_submitted_at_chk" CHECK ("status" = 'DRAFT' OR "submitted_at" IS NOT NULL);

-- 5. Evidence upload verification (device hash vs. server hash)
ALTER TABLE "evidence" ADD COLUMN "server_sha256" CHAR(64), ADD COLUMN "uploaded_at" TIMESTAMPTZ(3);
-- [manual] chain of custody: UPLOADED ⇒ server-computed hash present and equal to the device hash
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_uploaded_hash_chk"
  CHECK ("status" <> 'UPLOADED' OR ("server_sha256" IS NOT NULL AND "server_sha256" = "sha256" AND "uploaded_at" IS NOT NULL));
