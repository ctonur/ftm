#!/usr/bin/env bash
# Query-plan review on REALISTIC volume (docs/database/index-review.md). Creates a throw-away database, copies the schema of
# the running application database, loads synthetic data (20k users, 200k reports + locations, 400k evidence, 400k status
# changes, 600k audit rows), runs EXPLAIN (ANALYZE, BUFFERS) for the application's real queries, prints a summary and drops
# the scratch database again. The application database is only read (schema dump).
#   scripts/db-explain-review.sh [reports-count]      (default 200000; output also in artifacts/explain-review.txt)
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd); cd "$ROOT"
set -a; . ./.env; set +a
ENGINE=${CONTAINER_ENGINE:-$(command -v docker >/dev/null 2>&1 && echo docker || echo podman)}
N=${1:-200000}; DB=tg_explain_review; OUT=$ROOT/artifacts/explain-review.txt; mkdir -p "$ROOT/artifacts"
P() { "$ENGINE" exec -i tg-postgres psql -U "$POSTGRES_USER" -v ON_ERROR_STOP=1 -q "$@"; }
trap 'P -d postgres -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" >/dev/null 2>&1' EXIT

P -d postgres -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" -c "CREATE DATABASE $DB" >/dev/null
"$ENGINE" exec tg-postgres pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --schema-only --no-owner --no-privileges | P -d $DB >/dev/null
echo "▶ loading $N reports (+locations, evidence, history, audit)…"
START=$(date +%s)
P -d $DB <<SQL
INSERT INTO violation_categories (code, label_tr, enabled, updated_at) VALUES ('illegal_parking', 'Yanlış Park', true, now());
INSERT INTO users (email, full_name, updated_at, external_subject, email_verified)
  SELECT 'user'||g||'@example.test', 'User '||g, now(), 'sub-'||g, true FROM generate_series(1, 20000) g;
INSERT INTO locations (point, accuracy_m, source)
  SELECT tg_point(26 + random()*19, 36 + random()*6), round((random()*30)::numeric, 2), 'DEVICE_GPS' FROM generate_series(1, $N);
CREATE TEMP TABLE usr AS SELECT id, row_number() OVER (ORDER BY id) rn FROM users;
CREATE TEMP TABLE loc AS SELECT id, row_number() OVER (ORDER BY id) rn FROM locations;
INSERT INTO reports (tracking_code, reporter_id, category, status, incident_at, location_id, submitted_at, created_at, updated_at, description)
  SELECT 'TG-2026-'||lpad(g::text, 7, '0'), u.id, 'illegal_parking',
         (CASE WHEN g % 20 = 0 THEN 'DRAFT' WHEN g % 20 < 9 THEN 'SUBMITTED' WHEN g % 20 < 13 THEN 'UNDER_REVIEW' WHEN g % 20 < 17 THEN 'APPROVED_FOR_REVIEW' WHEN g % 20 < 19 THEN 'REJECTED' ELSE 'CLOSED' END)::report_status,
         now() - make_interval(secs => random() * 90 * 86400), l.id,
         CASE WHEN g % 20 = 0 THEN NULL ELSE now() - make_interval(secs => random() * 90 * 86400) END,
         now() - make_interval(secs => random() * 90 * 86400), now(), 'synthetic report '||g
  FROM generate_series(1, $N) g JOIN usr u ON u.rn = 1 + (g * 7919) % 20000 JOIN loc l ON l.rn = g;
INSERT INTO evidence (report_id, kind, status, storage_key, mime_type, size_bytes, sha256, server_sha256, uploaded_at, processing_status)
  SELECT r.id, 'PHOTO', 'UPLOADED', 'reports/'||r.id||'/evidence/'||k, 'image/jpeg', 1000000, x.h, x.h, now(), 'READY'
  FROM reports r CROSS JOIN generate_series(1, 2) k, LATERAL (SELECT md5(r.id::text||k::text)||md5(k::text||r.id::text) h) x;
INSERT INTO report_status_history (report_id, from_status, to_status, changed_by, created_at)
  SELECT id, NULL::report_status, 'DRAFT'::report_status, reporter_id, created_at FROM reports
  UNION ALL SELECT id, 'DRAFT'::report_status, status, reporter_id, submitted_at FROM reports WHERE status <> 'DRAFT';
INSERT INTO audit_logs (action, entity_type, entity_id, actor_id, created_at)
  SELECT 'report.status_changed', 'report', r.id, r.reporter_id, r.created_at FROM reports r CROSS JOIN generate_series(1, 3);
ANALYZE;
SQL
echo "  loaded in $(( $(date +%s) - START )) s; sizes: $(P -d $DB -tAc "select pg_size_pretty(pg_database_size('$DB'))")"

run() { # label, sql
  echo; echo "### $1"
  P -d $DB -tA -c "EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, TIMING OFF) $2" | grep -E "Scan|Sort|Aggregate|Limit|Join|Nested|Hash|Execution Time|Planning Time|Index Cond|Heap Fetches|Buffers: shared" | sed 's/^ *//' | head -24
}
{
echo "# EXPLAIN review on synthetic data: $N reports, 20000 users, $(P -d $DB -tAc 'select count(*) from evidence') evidence rows, $(P -d $DB -tAc 'select count(*) from audit_logs') audit rows"
USERID=$(P -d $DB -tAc "select reporter_id from reports group by 1 order by count(*) desc limit 1")
REPID=$(P -d $DB -tAc "select id from reports where status='SUBMITTED' offset 777 limit 1")
LOC=$(P -d $DB -tAc "select ST_X(point::geometry)||' '||ST_Y(point::geometry) from locations offset 5000 limit 1")
LON=${LOC% *}; LAT=${LOC#* }
run "1 citizen: my reports (list, page 1)" "SELECT id FROM reports WHERE deleted_at IS NULL AND reporter_id='$USERID' AND status <> 'DRAFT' ORDER BY created_at DESC, id LIMIT 20"
run "2 citizen: my reports (count for pagination)" "SELECT count(*) FROM reports WHERE deleted_at IS NULL AND reporter_id='$USERID' AND status <> 'DRAFT'"
run "3 reviewer queue: SUBMITTED, newest first, page 1" "SELECT id FROM reports WHERE deleted_at IS NULL AND status='SUBMITTED' ORDER BY created_at DESC, id LIMIT 20"
run "4 reviewer queue: deep page (OFFSET 20000)" "SELECT id FROM reports WHERE deleted_at IS NULL AND status='SUBMITTED' ORDER BY created_at DESC, id OFFSET 20000 LIMIT 20"
run "5 reviewer queue: count" "SELECT count(*) FROM reports WHERE deleted_at IS NULL AND status='SUBMITTED'"
run "6 report detail: by id" "SELECT * FROM reports WHERE id='$REPID' AND deleted_at IS NULL"
run "7 report detail: its evidence (ordered)" "SELECT id FROM evidence WHERE report_id='$REPID' ORDER BY created_at, id"
run "8 report detail: status history" "SELECT id FROM report_status_history WHERE report_id='$REPID' ORDER BY created_at, id"
run "9 idempotency lookup (reporter, client_request_id)" "SELECT id FROM reports WHERE reporter_id='$USERID' AND client_request_id='$(P -d $DB -tAc 'select gen_random_uuid()')'"
run "10 spatial: reports within 500 m of a point" "SELECT r.id FROM locations l JOIN reports r ON r.location_id=l.id WHERE ST_DWithin(l.point, ST_SetSRID(ST_MakePoint($LON,$LAT),4326)::geography, 500)"
run "11 spatial: 10 nearest reports (kNN)" "SELECT l.id FROM locations l ORDER BY l.point <-> ST_SetSRID(ST_MakePoint($LON,$LAT),4326)::geography LIMIT 10"
run "12 audit trail of one report" "SELECT id FROM audit_logs WHERE entity_type='report' AND entity_id='$REPID' ORDER BY created_at"
run "13 audit trail of one user (access audit / data-subject request)" "SELECT id FROM audit_logs WHERE actor_id='$USERID' ORDER BY created_at DESC LIMIT 50"
run "14 media sweep: interrupted derived-preview jobs" "SELECT id FROM evidence WHERE status='UPLOADED' AND processing_status IN ('PENDING','PROCESSING') AND uploaded_at < now() - interval '5 minutes' ORDER BY uploaded_at LIMIT 20"
run "15 upload expiry: active uploads past their deadline" "SELECT id FROM evidence_uploads WHERE status IN ('AUTHORIZED','VERIFYING') AND expires_at < now()"
run "16 dashboard: reports per status" "SELECT status, count(*) FROM reports WHERE deleted_at IS NULL GROUP BY status"
echo; echo "### index usage (idx_scan since load) and size"
P -d $DB -tA -F' | ' -c "SELECT relname, indexrelname, idx_scan, pg_size_pretty(pg_relation_size(indexrelid)) FROM pg_stat_user_indexes WHERE schemaname='public' AND relname IN ('reports','evidence','locations','audit_logs','report_status_history','evidence_uploads') ORDER BY relname, idx_scan DESC"
echo; echo "### table sizes"
P -d $DB -tA -F' | ' -c "SELECT relname, pg_size_pretty(pg_total_relation_size(oid)), reltuples::bigint FROM pg_class WHERE relkind='r' AND relnamespace='public'::regnamespace ORDER BY pg_total_relation_size(oid) DESC LIMIT 8"
} | tee "$OUT"
