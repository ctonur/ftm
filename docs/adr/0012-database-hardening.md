# ADR-0012: Database hardening — runtime role, tamper protection, UUIDv7, validated coordinates

- Status: Accepted
- Date: 2026-12-02
- Extends: [ADR-0007](0007-backend-nestjs-modular-monolith.md), [ADR-0010](0010-reporting-workflow-evidence-preservation.md)

## Context

The pre-Phase-7 review found that the API connected to PostgreSQL as the bootstrap **superuser that also owns the schema**; that identifiers were random UUIDv4; that PostGIS's `geography` cast silently *coerces*
out-of-range coordinates (a CHECK on the stored value cannot see the original input); that the client's UTC offset and the origin of coordinates were not recorded; and that nothing but application code protected verified
evidence and the audit trail from a role that is allowed to write those tables.

## Decision

1. **Two database identities.** `POSTGRES_USER` (owner, superuser in this bootstrap setup) is used only by the one-shot `api-migrate` and `db-roles` jobs and by operators. The API runs as **`POSTGRES_API_USER` (`tg_api`)**:
   no superuser/DDL/role creation, DML only on what the code needs, `audit_logs` and `report_status_history` append-only *at privilege level* (the triggers remain as a second line), no `DELETE` on reports/users/locations, no access to
   `_prisma_migrations`, `statement_timeout 30 s`, `lock_timeout 10 s`, `idle_in_transaction_session_timeout 60 s`. Grants are **explicit** (`app-role-grants.sql`, re-applied after every migration by the `db-roles` job) instead of default privileges,
   so a new table is invisible to the runtime role until reviewed. The integration tests run the application as such a role, so a missing privilege is a test failure, not a production surprise.
2. **Tamper protection in the database.** Triggers: verified evidence's fingerprint (hashes, key, version, size, type, report) is immutable (a missing version id may be filled once); verified evidence of a submitted report and reports past DRAFT cannot be hard-deleted;
   status history cannot be updated. The only opt-out is a transaction that sets `tg.allow_hard_delete = 'on'` **and** runs as a superuser (a custom setting alone is insufficient — any role may set one; found by a test and fixed before release).
3. **UUIDv7 for new rows** (`uuid_generate_v7()` as column default, RFC 9562 layout; PostgreSQL 17 has no built-in, 18 adds one). The application's own ids come from a monotonic generator (12-bit counter, RFC 9562 §6.2) so id order equals creation order within a process, which makes `ORDER BY created_at, id` deterministic.
   **Existing ids are never regenerated** — only column defaults change (tested, also on a copy of real data). Privacy note: the creation time (ms) is readable from the id; the same instant is already public as `createdAt`, and 74 random bits keep ids unguessable; authorization never relies on id secrecy.
4. **Validated coordinates:** `tg_point(lon, lat)` rejects out-of-range input *before* the geography cast; the repository uses it. A CHECK on stored values stays as defence in depth.
5. **Time and provenance:** instants stay UTC (`timestamptz`); the client's UTC offset is stored beside them (`incident_utc_offset_min`, `captured_utc_offset_min`); offset-less input is interpreted as UTC, never as the server's zone; locations record `source` (`device_gps|manual|unknown`), the device's fix time and the mock-provider flag — all explicitly *client-reported*.
6. **Integrity constraints:** unique `(report_id, sha256)`, `draft ⇒ submitted_at null`, offset and dimension ranges; three missing foreign-key indexes; `DATABASE_POOL_MAX` for the pool.
7. **Migrations are additive and reversible:** each has a rollback script (`prisma/rollbacks/`) verified on a copy of real data by `scripts/verify-migration-rollback.sh`; the first statement of a constraint migration refuses to run, before changing anything, if existing data would violate it.

## Consequences

* A compromised or buggy API process can no longer alter the schema, rewrite audit history, change evidence hashes or hard-delete reports. A compromised **owner** credential still can: the owner password lives only in `.env`/the secret store and is used by short-lived jobs. Next step: a non-superuser owner role (extensions are created at initialisation, so migrations do not need superuser).
* The audit log is append-only but **not tamper-evident** (a superuser can rewrite it). A hash chain with external anchoring is recommended before it is relied on as legal evidence ([schema-review](../database/schema-review.md) §5).
* `tg_app` is the *owner* name in `.env.example` (historical Phase-1 naming), `tg_api` the runtime role — a naming trap documented in the schema review.
* New tables need an explicit grant review; forgetting it makes a feature fail loudly in the integration tests, not silently over-privileged.
* Statement timeouts apply to the runtime role only; long operator queries run under the owner role.
