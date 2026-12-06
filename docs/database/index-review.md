# Index and query-performance review (pre-Phase-7)

Date: 2026-12-02 · Reproduce: `scripts/db-explain-review.sh 200000` (creates a throw-away database, copies the schema of the running one, loads synthetic data,
runs `EXPLAIN (ANALYZE, BUFFERS)` for the application's real queries, prints a summary, **drops the scratch database**; raw output in `artifacts/explain-review.txt`).

**Why synthetic data:** the development database holds ~16 reports; at that size PostgreSQL always chooses sequential scans and nothing is proven. The
review therefore loads **200 000 reports** (20 000 users, 200 000 locations spread over Turkey's bounding box, 400 000 evidence rows, 390 000 status changes,
600 000 audit rows; ≈ 650 MB) on the project's PostgreSQL 17 + PostGIS 3.7 image running in a 4 GiB VM. Statuses: 5 % draft, 40 % submitted, 20 % under review, 20 % approved, 10 % rejected, 5 % closed.
Timings vary by ±25 % between runs (two complete runs were made; the table shows the second, the deep-page query the range). Limits of the method: synthetic uniform data (real hot spots will be more skewed), warm cache, a single connection, no concurrent writers.

## 1. Results (execution time, warm cache)

| # | Query (as the API issues it) | Plan | Time |
|---|---|---|---|
| 1 | citizen: my reports, page 1 (`reporter_id`, not draft, `ORDER BY created_at DESC, id LIMIT 20`) | bitmap scan on `reports_reporter_id_created_at_idx` | 0.18 ms |
| 2 | citizen: count for pagination | same index | 0.06 ms |
| 3 | reviewer queue: `status = SUBMITTED`, newest first, page 1 | index scan `reports_status_created_at_idx` | 0.28 ms |
| 4 | reviewer queue: **deep page** `OFFSET 20000` | same index, but 20 000 rows skipped | **41–51 ms** (two runs) |
| 5 | reviewer queue: count of one status | parallel sequential scan | 9.6 ms |
| 6 | report by id | primary key | 0.15 ms |
| 7 | evidence of a report (ordered) | `evidence_report_id_idx` | 0.21 ms |
| 8 | status history of a report | `report_status_history_report_id_created_at_idx` | 0.18 ms |
| 9 | idempotency lookup `(reporter_id, client_request_id)` | unique index | 0.03 ms |
| 10 | spatial: reports within 500 m of a point | **GiST** `locations_point_idx` + join on `reports_location_id_key` | 10.7 ms execution + 8.2 ms planning |
| 11 | spatial: 10 nearest reports (kNN, `<->`) | GiST | 5.3 ms execution + 6.0 ms planning |
| 12 | audit trail of one report | `audit_logs_entity_type_entity_id_idx` | 0.04 ms |
| 13 | audit trail of one **user** (access audit / data-subject request) | `audit_logs_actor_id_created_at_idx` (new) | 0.10 ms |
| 14 | media sweep: interrupted derived-preview jobs | `evidence_processing_status_uploaded_at_idx` (new) | 0.22 ms |
| 15 | upload expiry: active uploads past their deadline | sequential scan — the table was empty in this data set | n/a |
| 16 | dashboard: reports per status | parallel sequential scan | 12.5 ms |

**Assessment:** every latency-critical path (list, detail, evidence, idempotency, audit, spatial) uses an index and answers in about 11 ms or less at 200 000 reports (excluding the two known weak spots I1/I2). **PASS.**

## 2. Findings

| # | Finding | Class | Recommendation |
|---|---|---|---|
| I1 | **Offset pagination degrades linearly** (41–51 ms at offset 20 000; roughly 10× more at offset 200 000 – extrapolated, not measured). The reviewer queue is the first place this will hurt | **WARNING** | keyset pagination (`WHERE (created_at, id) < ($last_created_at, $last_id)`) for the reviewer queue, keep offset for citizens (small lists). API contract change → do it with the reviewer UI, not silently |
| I2 | Counting one status (Q5) and the dashboard (Q16) read the whole table (10–13 ms at 200 k; grows linearly) | **WARNING** | partial index on `(status) WHERE deleted_at IS NULL`, or a small counter table/materialised view refreshed on status change, once counts matter for the UI |
| I3 | Three FK columns without an index were found and indexed: `audit_logs.actor_id`, `report_status_history.changed_by`, `evidence_uploads.created_by` | **PASS** (fixed) | — |
| I4 | New indexes for the media sweep and upload expiry were added with the features that need them | **PASS** | — |
| I5 | Indexes unused by this workload: `audit_logs_created_at_idx` (12 MB), `reports_incident_at_idx` (5 MB), `reports_category_idx` (1 MB) | **WARNING** | **not removed**: the API offers `sortBy=incidentAt` and a `category` filter that this synthetic workload did not exercise, and with one enabled category the category index is meaningless today. Decide from `pg_stat_user_indexes` on real traffic; drop what stays at 0 scans |
| I6 | `evidence_report_id_sha256_key` (57 MB) is the largest evidence index. It also serves `evidence_report_id_idx` lookups, which makes that index (12 MB) partly redundant | **WARNING** | candidate to drop `evidence_report_id_idx` after confirming plans (left in place: no benefit worth the risk now) |
| I7 | Spatial queries: planning time (6–8 ms) is as large as execution on the 200 k set because of PostGIS statistics lookups | **WARNING** | use prepared statements / the pool's statement cache in the hot path if radius search becomes a primary query |
| I8 | Plans on much larger data and under concurrent load were not measured | **NOT VERIFIED** | repeat with `scripts/db-explain-review.sh 2000000` on production-like hardware before launch |

## 3. Index inventory after the review

| Table | Indexes (purpose) |
|---|---|
| `reports` | PK · `tracking_code` unique · `location_id` unique · `(reporter_id, client_request_id)` unique (idempotency) · `(reporter_id, created_at DESC)` (citizen list) · `(status, created_at DESC)` (queue) · `category` · `incident_at` |
| `evidence` | PK · `storage_key` unique · `(report_id, sha256)` unique (no duplicate file) · `report_id` · `(processing_status, uploaded_at)` (sweep) |
| `evidence_uploads` | PK · `staging_key` unique · `(evidence_id, created_at DESC)` · `(status, expires_at)` (expiry) · `created_by` |
| `evidence_derivatives` | PK · `storage_key` unique · `(evidence_id, kind)` unique |
| `locations` | PK · **GiST** `point` |
| `report_status_history` | PK · `(report_id, created_at)` · `changed_by` |
| `audit_logs` | PK · `(entity_type, entity_id)` · `created_at` · `(actor_id, created_at DESC)` |
| `users` | PK · `external_subject` unique · `email` unique (citext) |
| `violation_categories` | PK `code` |

Partial indexes were not used because Prisma's schema language cannot declare them and the drift check (`prisma migrate diff`) would then report a difference.

## 4. Statistics and maintenance

Autovacuum is on (PostgreSQL default); `ANALYZE` after bulk loads is part of the review script. Table bloat, autovacuum lag and long-running transactions are
**NOT VERIFIED** (nothing ran long enough); the runtime role's `idle_in_transaction_session_timeout = 60 s` prevents forgotten transactions from blocking vacuum.
