# Database schema review (pre-Phase-7)

Date: 2026-12-02 · Scope: `services/api/prisma/schema.prisma`, all migrations, the live development database, the integration tests.
Method: read the schema and SQL, queried the running database (constraint/FK/index inventory, integrity probes), measured query plans on
synthetic data of realistic size ([index-review.md](index-review.md)), and wrote tests for every protection claimed below.

Classification: **PASS** verified and working · **WARNING** improvement recommended, not blocking · **FAIL** broken, insecure or incomplete ·
**NOT VERIFIED** insufficient evidence. "Initial" is the state before this review, "Now" the state after the changes in migrations
`20261201120000_pre_phase7_hardening` and `20261202090000_evidence_version_fill_once`.

## 1. Inventory (live database)

11 tables (8 domain tables + `violation_categories` + Prisma's `_prisma_migrations` + PostGIS `spatial_ref_sys`), 10 foreign keys, 23 CHECK
constraints, 36 indexes, 5 triggers, 0 `timestamp without time zone` columns. 6 migrations; the application and the migrations are applied by
separate roles (§8).

| Table | Purpose | Rows are removed by |
|---|---|---|
| `users` | Keycloak `sub` ↔ person mapping | soft delete (`deleted_at`); erasure = anonymisation (privacy-review) |
| `reports` | citizen reports | soft delete only (hard delete blocked once past DRAFT) |
| `locations` | incident coordinates, `geography(Point,4326)` + provenance | with the report's erasure procedure |
| `evidence` | one row per photo/video, hashes, storage reference, server-measured media properties | drafts only; verified evidence is protected |
| `evidence_uploads` | every upload attempt (controlled upload reference) | retention job (proposed) |
| `evidence_derivatives` | thumbnails (separate bucket) | with their evidence |
| `report_status_history` | who changed which status when | append-only |
| `audit_logs` | security/audit trail | append-only |
| `violation_categories` | data-driven category catalogue | operator SQL |

## 2. Findings

| # | Area | Finding | Initial | Action | Now |
|---|---|---|---|---|---|
| D1 | Permissions | The API container connected as `POSTGRES_USER`, a **PostgreSQL superuser** that also owns the schema. A SQL-injection or code defect would have had full control, including removing the audit triggers | **FAIL** | Runtime role `tg_api` (no superuser/DDL/create-role, DML only where the code needs it, audit log and status history append-only at privilege level, no hard delete of reports/users/locations, no access to `_prisma_migrations`, 30 s statement / 10 s lock / 60 s idle-in-transaction timeouts). Applied by the `db-roles` job; **the integration tests run the application as such a role**. Details: [ADR-0012](../adr/0012-database-hardening.md) | **PASS** (database-hardening tests + the `infra:verify` role checks) |
| D2 | Identifiers | All 8 primary keys are UUIDs, but random UUIDv4 (poor B-tree locality, no time order) | WARNING | `uuid_generate_v7()` (RFC 9562) as column default; the application's own ids (`evidence`, `evidence_uploads`) use a monotonic UUIDv7 generator. **Existing ids are never rewritten** (tested: ids and rows identical before/after, also on a copy of real data) | **PASS** |
| D3 | PostGIS | The `geography` cast **silently coerces** out-of-range input (`lat 91` became a valid point) — a CHECK on the stored value cannot catch it. Only the DTO validated coordinates | **FAIL** | `tg_point(lon, lat)` validates **before** the cast and is used by the repository; a CHECK on stored values stays as defence in depth. Tested with ±90/±180 limits, NaN, NULL | **PASS** |
| D4 | Time | Instants were stored in UTC, but the client's UTC offset was lost (`2026-12-01T10:15+03:00` became `07:15Z` for ever) | WARNING | `reports.incident_utc_offset_min`, `evidence.captured_utc_offset_min` (CHECK ±14 h), `locations.captured_at`; offset-less input is treated as UTC (never server time zone). See [gps-and-time](../location/gps-and-time.md) | **PASS** (35 tests) |
| D5 | Determinism | Evidence rows created in one transaction share `created_at`; `ORDER BY created_at` was **non-deterministic** for ties (found when a new index changed the plan) → unstable evidence order and download file numbers | **FAIL** | Tie-break by `id`; UUIDv7 generator made monotonic (RFC 9562 §6.2) so id order = creation order. Tested (same order 6× in a row) | **PASS** |
| D6 | Relationships | 3 foreign-key columns had no index (`audit_logs.actor_id`, `report_status_history.changed_by`, `evidence_uploads.created_by`) → deleting/anonymising a user scans the table | WARNING | indexes added; `audit_logs(actor_id, created_at DESC)` serves the access-audit query | **PASS** (measured, index-review §Q13) |
| D7 | Constraints | "The same file twice in one report" was enforced only in application code | WARNING | unique `(report_id, sha256)`; the migration refuses to run, **before changing anything**, if duplicates exist | **PASS** |
| D8 | Evidence integrity | A role with write access could change hashes/storage keys of verified evidence or delete it | WARNING | trigger: fingerprint fields immutable once `UPLOADED` (a missing `storage_version_id` may be filled once), verified evidence of a submitted report cannot be deleted; same for report hard-deletes. The only opt-out is a *superuser* session that also sets `tg.allow_hard_delete` (a setting alone is not enough: any role can set one — found and fixed during testing) | **PASS** |
| D9 | Data | 6 `UPLOADED` evidence rows from before Phase 5 have no `storage_version_id`, so downloads cannot be pinned to the verified version | WARNING | filling it once is now permitted; procedure in [evidence-architecture](../media/evidence-architecture.md) | **WARNING** (procedure documented, not run: the 6 rows are development test data) |
| D10 | Lifecycle | `locations` rows are not removed with their report → orphaned coordinates after an erasure | WARNING | erasure procedure in [privacy-review](../security/privacy-review.md); live data has 0 orphans | **WARNING** |
| D11 | Lifecycle | Retention periods were undefined and no deletion jobs exist | WARNING | proposed periods in §6 (need legal confirmation); jobs not implemented | **WARNING** |
| D12 | Audit | `audit_logs` is append-only (trigger + privileges) but **not tamper-evident**: a superuser or someone with storage access could rewrite history undetectably | WARNING | evaluated in §5: hash chain + external anchoring recommended before the audit log is used as legal evidence | **WARNING** |
| D13 | Permissions | Migrations still run as the (superuser) owner role | WARNING | acceptable for the short-lived job; next step: a non-superuser owner role (extensions are pre-created, so migrations do not need superuser) | **WARNING** |
| D14 | Pooling | pool size was hard-coded (10) | WARNING | `DATABASE_POOL_MAX`; role-level timeouts protect the pool; PgBouncer behaviour with the `pg` adapter was not tested | PASS (setting) / **NOT VERIFIED** (pooler) |
| D15 | Transactions | External I/O (MinIO, S3 multipart) must not happen inside DB transactions | — | code review of every `$transaction`: storage calls are always before or after, never inside (`authorize`, `finalize`, `removeEvidence`, `deleteDraft`, thumbnail job); evidence claims use atomic `UPDATE … WHERE status = …` instead of long transactions | **PASS** |
| D16 | Types | all timestamps `timestamptz(3)`, money-like/measure values `numeric`, enums for closed sets, no `bytea` | — | live check: 0 `timestamp without time zone` columns; test "no binary data in PostgreSQL" | **PASS** |
| D17 | Integrity of live data | orphan locations, reports without location, evidence without report, submitted reports with non-uploaded or no evidence | — | probed on the live database: **0** of each | **PASS** |
| D18 | Migrations | strategy | — | additive, hand-reviewed SQL, each with a tested rollback script (`prisma/rollbacks/`) and a data-preservation test; Prisma applies them through the `api-migrate` job | **PASS** (see §7) |
| D19 | Scale | restore time and query behaviour above ~200k reports | — | plans measured at 200k reports / 400k evidence / 600k audit rows; restore time measured only for MB-sized data | **NOT VERIFIED** beyond that volume |

## 3. Relationships and cascade behaviour

| Foreign key | On delete | Why |
|---|---|---|
| `reports.reporter_id → users` | RESTRICT | a user with reports cannot be deleted; erasure = anonymisation |
| `reports.category → violation_categories` | RESTRICT | catalogue entries are disabled, not deleted |
| `reports.location_id → locations` | SET NULL | location is optional in the model |
| `evidence.report_id → reports` | CASCADE | only reachable for drafts (hard delete of other reports is blocked) |
| `evidence_uploads.evidence_id`, `evidence_derivatives.evidence_id → evidence` | CASCADE | attempts and derivatives have no meaning without their evidence |
| `evidence_uploads.created_by → users` | RESTRICT | upload history must keep its actor |
| `report_status_history.report_id → reports` | CASCADE | same as evidence |
| `report_status_history.changed_by`, `audit_logs.actor_id → users` | SET NULL | history/audit outlive an anonymised user |

## 4. Constraints that protect the business rules

`reports`: version ≥ 1; `status <> DRAFT ⇒ submitted_at set` **and** `DRAFT ⇒ submitted_at null`; UTC offset ±14 h · `evidence`: SHA-256 is 64 hex
characters; size 1 … 500 MB; `UPLOADED ⇒ server_sha256 = sha256`; offset ±14 h; width/height > 0, fps in (0, 1000] · `evidence_uploads`:
multipart rows have an upload id and 1 … 10 000 parts, staging key format, `VERIFIED ⇒ completed_at` · `locations`: accuracy ≥ 0, coordinates in range ·
`violation_categories`: code pattern, evidence limits, non-empty media kinds · unique: tracking code, `(reporter_id, client_request_id)`,
`(report_id, sha256)`, storage keys, Keycloak `sub`, e-mail (case-insensitive).

## 5. Audit records: append-only vs tamper-evident

*Now*: `audit_logs` and `report_status_history` are append-only through (a) triggers, (b) revoked `UPDATE/DELETE/TRUNCATE` privileges for the runtime role,
(c) the runtime role cannot disable triggers (`ALTER TABLE … DISABLE TRIGGER`, `session_replication_role` are denied — tested).
*Not covered*: the schema owner/superuser, and anyone with access to the database files or backups.
*Recommendation* (before the audit log is relied on as evidence, WARNING D12): add `prev_hash`/`row_hash` columns filled by a `BEFORE INSERT` trigger
(`row_hash = sha256(prev_hash || canonical row)`), and periodically export the chain head to a system the database administrators cannot write (e.g. a
signed daily file in the WORM bucket, or an external log service). Verification then detects any rewrite or deletion in the middle of the chain. Not
implemented here: it changes the append path and needs an operational owner for the anchor.

## 6. Retention and deletion — proposal (needs legal confirmation, not legal advice)

| Data | Proposed retention | State |
|---|---|---|
| Draft reports never submitted (incl. staged/uploaded bytes) | 30 days after last change, then hard delete (permitted by the guards for drafts) | not implemented |
| Submitted reports, evidence, locations | defined by the processing purpose and the authority's rules; placeholder: 5 years after closure | not implemented — **owner: data controller** |
| Rejected reports | placeholder: 1 year after closure | not implemented |
| `evidence_uploads` (attempt history) | 90 days after the attempt ended | not implemented |
| `audit_logs`, `report_status_history` | at least as long as the reports they describe; audit-only events 2 years | not implemented (append-only by design) |
| Keycloak events | 30 days | **implemented** (realm event config) |
| Staging objects | 1 day | **implemented** (bucket lifecycle) |
| Backups | 30 daily + 12 monthly, encrypted | script exists; scheduling is operational |

A retention job must run as the owner role and opt in per transaction (`SET LOCAL tg.allow_hard_delete = 'on'`); the runtime role cannot.

## 7. Migration strategy

Prisma `migrate deploy` in the one-shot `api-migrate` job before the API starts; migrations are **additive** and reviewed by hand (`prisma migrate diff`
output is never applied blindly: it once wanted to drop a column). Every migration since Phase 4 has a data-preservation test and, since this review, a
rollback script proven by `scripts/verify-migration-rollback.sh` (restores a backup into a throw-away database, migrates, rolls back, compares the
schema dumps). Rules: never edit an applied migration; destructive steps only as expand → migrate data → contract across releases. For rolling
deployments the old API must work against the new schema (additive changes guarantee that); the `db-roles` job re-applies grants after each migration —
between migration and job a new table is invisible to the runtime role, which is safe (deny by default).

## 8. Roles

| Role | Purpose | Rights |
|---|---|---|
| `POSTGRES_USER` (`tg_app` in `.env.example` — historical name) | schema owner; used only by the `api-migrate`, `db-roles` jobs and operators | superuser (bootstrap) |
| `POSTGRES_API_USER` (`tg_api`) | the API | see D1 |
| `keycloak` | Keycloak's own database | owner of the `keycloak` database only |

Note the naming trap: `tg_app` is the **owner/superuser**, not the application's runtime identity.
