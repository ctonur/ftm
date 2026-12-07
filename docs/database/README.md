# Database

**Engine:** PostgreSQL 17 + PostGIS 3 (local: `infrastructure/docker`, ADR-0004).
**Schema owner:** `services/api` via Prisma 7 ([schema.prisma](../../services/api/prisma/schema.prisma)), ADR-0007.
**Reviewed and hardened before Phase 7:** [schema-review](schema-review.md) (constraints, FKs, UUIDv7, time, retention proposals) · [index-review](index-review.md) (EXPLAIN on 200 000 reports) · [backup-restore](backup-restore.md) (encrypted backup, restore into an isolated container, rollback verification) · [ADR-0012](../adr/0012-database-hardening.md).

**Two database identities:** the owner (`POSTGRES_USER`) runs migrations and the `db-roles` job only; the API connects as the least-privilege role `tg_api` (no DDL, explicit grants in `infrastructure/docker/postgres/app-role-grants.sql`, `audit_logs` and `report_status_history` append-only, no hard delete of reports/users/locations).

## Migrations

| Migration | Contents |
|---|---|
| `20261115000000_init` | Extensions, enums, 6 tables, indexes, FKs, CHECK constraints, tracking sequence, append-only audit triggers |
| `20261115100000_auth_identity` | `users.external_subject` (Keycloak `sub`, unique), `identity_provider`, `email_verified`, `last_login_at` |
| `20261130000000_reporting_workflow` | **Hand-written, data-preserving.** Renames status values (`AI_PRE_SCREENED→PROCESSING`, `FORWARDED_TO_AUTHORITY→APPROVED_FOR_REVIEW`, default `DRAFT`), adds the `violation_categories` table (10 seeded codes, only `illegal_parking` enabled), converts `reports.category` from enum to varchar + FK, adds `client_request_id` (idempotency), `submitted_at` (backfilled), evidence `server_sha256` / `uploaded_at` |
| `20261130120000_media_upload_service` | Phase 5 (generated + `[manual]` backfill/CHECKs): `evidence` gains `original_filename`, `storage_version_id`, `duration_ms`, `processing_status`, `processing_error`; new tables `evidence_uploads` (every upload attempt) and `evidence_derivatives` (thumbnails); enums `evidence_processing_status`, `upload_mode`, `upload_status`, `derivative_kind`; CHECKs on filenames, durations, staging-key format, multipart consistency, derivative hashes |
| `20261201120000_pre_phase7_hardening` | **Additive, guarded, reversible** ([rollback](../../services/api/prisma/rollbacks/20261201120000_pre_phase7_hardening.down.sql)). `uuid_generate_v7()` column defaults (existing ids untouched), `tg_point()` (validated coordinates), `tg_hard_delete_allowed()`; `reports.incident_utc_offset_min`, `evidence.captured_utc_offset_min`, `width`/`height`/`fps`; `locations.source` (enum `location_source`: DEVICE_GPS/MANUAL/UNKNOWN), `captured_at`, `mock_provider_detected`; unique `(report_id, sha256)`, draft ⇒ not submitted, range CHECKs, 3 foreign-key indexes + 2 indexes for the thumbnail and upload-expiry sweeps; triggers: verified-evidence fingerprint immutable, hard delete blocked. First statement refuses to run if the unique index would fail |
| `20261202090000_evidence_version_fill_once` | Lets a missing `storage_version_id` (legacy rows) be filled once; every other change to verified evidence stays blocked ([rollback](../../services/api/prisma/rollbacks/20261202090000_evidence_version_fill_once.down.sql)) |
| `20261206100000_phase6_gps_time` | **Additive, reversible** ([rollback](../../services/api/prisma/rollbacks/20261206100000_phase6_gps_time.down.sql)). Phase 6 (TG-0029): nullable columns without defaults + CHECKs, no enum type. `locations.permission_status`/`permission_accuracy`/`fix_kind`/`device_fix_distance_m`, `reports.device_timezone`/`clock_skew_sec`, `evidence.metadata_captured_at`/`metadata_captured_utc_offset_min`/`metadata_time_source`. Field dictionary: [gps-and-time §6](../location/gps-and-time.md#6-alan-sözlüğü-faz-6-tg-0028) |

- Both new migrations were applied to a restored copy of real data, rolled back, and the schema dumps compared (`npm run migration:rollback-check`): row counts and ids unchanged, schema identical after rollback.
- Apply: `prisma migrate deploy` – automatically by the Compose `api-migrate` job before the API starts.
- SQL is generated with `prisma migrate diff`, plus hand-written sections marked `[manual]`. If the generated diff
  would drop or recast data (as for `reporting_workflow`), the migration is written by hand and covered by a
  data-preservation test (`database.int-spec.ts` migrates a scratch DB to the previous version, inserts legacy rows,
  applies the new migration and checks the rows).
- Drift check (CI-ready): `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code`
  must report an empty migration (covered by integration tests).
- Never edit an applied migration; add a new one.
- `infrastructure/docker/postgres/initdb` only creates extensions on first volume init; schema is never created there.

## Entities

All primary keys are **UUID**: rows created before the hardening migration keep their random v4 ids; new rows get **UUIDv7** (`uuid_generate_v7()` default, monotonic generator in the application). Timestamps are `timestamptz(3)` in UTC with the original offset stored beside the instants the device reports; names are `snake_case`.

| Table | Purpose | Notes |
|---|---|---|
| `users` | Citizens, reviewers, admins | `external_subject` = Keycloak `sub` (unique), `email citext unique`, `role` (informational snapshot – authorization uses token roles), soft delete `deleted_at` |
| `violation_categories` | Category catalogue (data, not enum) | `code` PK (CHECK `^[a-z][a-z0-9_]{1,63}$`), `label_tr`, `description_tr`, `icon`, `enabled`, `sort_order`, `min_evidence`/`max_evidence` (CHECK), `allowed_media_kinds media_kind[]` (non-empty), `max_video_seconds` |
| `reports` | Violation reports | `tracking_code` (TG-YYYY-NNNNNN), `category` → `violation_categories.code`, `status` (default `DRAFT`), `incident_at`, `submitted_at` (CHECK: set unless draft), `client_request_id` (unique per reporter – idempotent create), `version` (optimistic lock), soft delete |
| `locations` | Incident location (1:1 with report) | `point geography(Point,4326)` + **GiST** index, accuracy, address/city/district |
| `evidence_uploads` | One row per upload attempt (the controlled upload reference) | `mode` (single/multipart/proxy), `status` (authorized → verifying → verified/failed/aborted), server-generated `staging_key` (`uploads/{evidence}/{upload}`), `s3_upload_id`, `part_size`/`part_count`, `failure_code`, `expires_at`, `claimed_at` (atomic claim: one verification at a time), `completed_at`; history is kept |
| `evidence_derivatives` | Thumbnails (never the original) | `kind`, `storage_key` (in the separate derived bucket), `mime_type`, `size_bytes`, `sha256`, `width`/`height`; unique per (evidence, kind) |
| `evidence` | Media **metadata** | `storage_key` (MinIO object key), `mime_type`, `size_bytes`, `sha256` (declared by device, CHECK hex-64), `server_sha256` (computed while storing), `uploaded_at`, `status`, `original_filename` (sanitised, informational), `storage_version_id` (S3 version of the verified original; downloads are pinned to it), `duration_ms` (measured by the server), `processing_status`; CHECK `evidence_uploaded_hash_chk`: `UPLOADED` ⇒ `server_sha256 = sha256` |
| `report_status_history` | Every status change | from/to, `changed_by`, `reason` |
| `audit_logs` | Security/audit trail | **append-only**: UPDATE/DELETE (row trigger) and TRUNCATE (statement trigger) raise errors |

**No binary data in PostgreSQL.** There are no `bytea` columns (verified by test); media bytes live in MinIO under
`reports/<reportId>/evidence/<evidenceId>`, keys are generated server-side.

Enums: `user_role`, `report_status` (DRAFT, SUBMITTED, PROCESSING, UNDER_REVIEW, APPROVED_FOR_REVIEW, REJECTED, CLOSED),
`media_kind`, `evidence_status`, `evidence_processing_status`, `upload_mode`, `upload_status`, `derivative_kind`
(API exposes lowercase codes identical to `packages/shared-types`, verified by a unit test).

Key indexes: `reports(reporter_id, created_at desc)`, `reports(status, created_at desc)`, `reports(category)`,
`reports(incident_at)`, `locations USING gist(point)`, `audit_logs(entity_type, entity_id)`.

## Local access

```bash
podman exec -it tg-postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"     # or docker exec
DEV_PORTS=1 scripts/compose.sh up -d                                         # 127.0.0.1:5432 for GUI tools
```

Keycloak uses its **own** database `keycloak` (role `keycloak`, not superuser, created by `keycloak-db-init`).
Users are not seeded: rows are created from Keycloak on first authenticated request.

Enable a further category (no code change): `UPDATE violation_categories SET enabled = true WHERE code = '…';`
(the API caches the list for 30 s).

Integration tests use a separate database `<POSTGRES_DB>_test` that is **dropped and re-migrated on every run**;
the setup refuses any database whose name does not end in `_test`.

Reset all local data (destructive): `scripts/compose.sh down -v`.
