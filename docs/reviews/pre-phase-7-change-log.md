# Pre-Phase-7 hardening — change log

Date: 2026-12-02 · Scope: everything that changed since the **first recovery point** of this review (`backups/20261201T220146Z`, taken before any change). Lists are computed by comparing the source snapshot inside that backup with the current tree, so they are exact, not remembered.
Comparison rules: `node_modules`, build output (`dist`, `generated`, `coverage`), `backups/`, `artifacts/`, `.env` and key files are excluded. The repository has no git history, so this is the only change record at file level.
Companions: [review](pre-phase-7-review.md) · [test report](pre-phase-7-test-report.md) · [security report](pre-phase-7-security-report.md) · [recovery plan](pre-phase-7-recovery-plan.md) · [CHANGELOG](../../CHANGELOG.md) (release notes).

**Totals:** 74 files added, 66 modified, 0 removed, 170 unchanged. Of the added files 30 are Markdown documents; 10 existing Markdown files were updated.

## 1. Database migrations created

| Migration | Rollback script | Verified |
|---|---|---|
| [`20261201120000_pre_phase7_hardening`](../../services/api/prisma/migrations/20261201120000_pre_phase7_hardening/migration.sql) | [down script](../../services/api/prisma/rollbacks/20261201120000_pre_phase7_hardening.down.sql) | applied to a restored copy of real data → no row/id changed → rolled back → schema dump identical, row counts identical, migration record removed |
| [`20261202090000_evidence_version_fill_once`](../../services/api/prisma/migrations/20261202090000_evidence_version_fill_once/migration.sql) | [down script](../../services/api/prisma/rollbacks/20261202090000_evidence_version_fill_once.down.sql) | same procedure, repeated in the final run (`npm run migration:rollback-check`) |

Both are **additive** (no `DROP`, no `UPDATE` of existing values, no regenerated id). The first one refuses to run, before changing anything, if the new unique index `(report_id, sha256)` would fail. Contents: [database README](../database/README.md#migrations), [ADR-0012](../adr/0012-database-hardening.md). A hand-edit of the first migration (superuser requirement for the hard-delete opt-out) was made **before release**, rolled back on the development database with the tested down script and re-applied.

Database objects outside migrations: runtime role `tg_api` and its grants ([`app-role.sh`](../../infrastructure/docker/postgres/app-role.sh), [`app-role-grants.sql`](../../infrastructure/docker/postgres/app-role-grants.sql)), applied by the `db-roles` job after every migration.

## 2. API contract changes (all additive — nothing removed or renamed on the wire)

| Change | Kind |
|---|---|
| `GET /api/v1/reports/{reportId}/evidence` and `GET …/evidence/{evidenceId}` | new operations (the previous OpenAPI snapshot did not list any evidence read endpoint) |
| Response fields: `createdAt`, `incidentUtcOffsetMinutes` (report); `source`, `capturedAt`, `mockProvider` (location); `width`, `height`, `fps`, `capturedUtcOffsetMinutes` (evidence) | new, optional for clients (legacy rows: `null` / `unknown`) |
| Request fields `location.source`, `location.capturedAt`, `location.mockProvider` | new, optional |
| Path parameter `{id}` → `{reportId}` in the OpenAPI document | documentation/generated-client naming only; **URLs are identical** |
| `429 RATE_LIMITED` with `Retry-After`; `413` for JSON bodies > 100 kB; `Cache-Control: no-store` on every response; `X-Trace-Id` response header | new behaviour on existing operations |
| Swagger UI disabled by default when `NODE_ENV=production` | behaviour |
| Version 0.5.0 → 0.6.0 | – |

## 3. New and changed configuration

| Item | Change |
|---|---|
| `.env` (required, new) | `POSTGRES_API_USER`, `POSTGRES_API_PASSWORD` — **existing `.env` files must add them**; the `db-roles` job creates the role |
| `.env` (recommended, new) | `BACKUP_PASSPHRASE` |
| `.env` (optional, new) | `API_RATE_LIMIT_IP_PER_MINUTE`, `API_RATE_LIMIT_USER_PER_MINUTE`, `API_RATE_LIMIT_WRITE_PER_MINUTE`, `API_TRUST_PROXY_HOPS` |
| API environment (new, with defaults) | `DATABASE_POOL_MAX`, `RATE_LIMIT_ENABLED`, `RATE_LIMIT_IP_PER_MINUTE`, `RATE_LIMIT_USER_PER_MINUTE`, `RATE_LIMIT_WRITE_PER_MINUTE`, `TRUST_PROXY_HOPS`, `REQUEST_BODY_LIMIT`, `METRICS_PORT`, `METRICS_HOST`, `MEDIA_SWEEP_INTERVAL_MS`; `SWAGGER_ENABLED` now defaults to false in production — table in [services/api/README](../../services/api/README.md#environment) |
| Compose | new job `db-roles`; the API connects as `tg_api`; resource limits and `cap_drop` on services; API `DATABASE_URL` no longer uses the owner; `minio-init` security options |
| Ports | unchanged; metrics port 9464 exists inside the internal network only (not published) |
| npm scripts (root) | `lint`, `audit:gate`, `backup`, `backup:verify`, `migration:rollback-check`, `docs:check`, `sbom`, `infra:rebuild` (now also pulls Keycloak and MinIO) |
| npm dependencies | API: `prom-client` 15.1.3 (new); root: ESLint toolchain (dev) and an `effect` override 3.22.5 (advisory fix) |
| Container images | API: production-only dependency tree, `apt-get upgrade`, no `npm`/`corepack`; PostgreSQL: rebuilt with OS updates; gateway: own Dockerfile (`apk upgrade`, nginx 1.31.7 — nginx configuration itself was already changed before this review's baseline) |

## 4. Behaviour that existing deployments will notice

1. The API needs the runtime role; without `POSTGRES_API_*` the stack refuses to start (Compose refuses missing/`CHANGE_ME` values).
2. Rate limits are on (600/min per IP, 120/min per user and route, 30/min for writes); behind a reverse proxy set `API_TRUST_PROXY_HOPS`.
3. Reports can no longer be hard-deleted and verified evidence can no longer be altered by the application role.
4. Coordinates outside −90…90 / −180…180 are rejected by the database as well.
5. Backups no longer contain `.env`; the first recovery point of this review still does (encrypted).

## 5. How to undo

| What | How |
|---|---|
| A migration | `psql -v ON_ERROR_STOP=1 -1 -f services/api/prisma/rollbacks/<migration>.down.sql` as the owner, then `prisma migrate resolve --rolled-back <name>` (procedure and failure modes: [recovery plan](pre-phase-7-recovery-plan.md)) |
| The runtime role | point `DATABASE_URL` of the `api` service back to the owner; `DROP OWNED BY tg_api; DROP ROLE tg_api;` |
| Everything | restore `backups/20261201T220146Z.tar.enc` (database, Keycloak, evidence, source snapshot) — [backup-restore](../database/backup-restore.md) |

## 6. Files

### Added (74)

**Database (schema, migrations, rollbacks)** (4)

- [services/api/prisma/migrations/20261201120000_pre_phase7_hardening/migration.sql](../../services/api/prisma/migrations/20261201120000_pre_phase7_hardening/migration.sql)
- [services/api/prisma/migrations/20261202090000_evidence_version_fill_once/migration.sql](../../services/api/prisma/migrations/20261202090000_evidence_version_fill_once/migration.sql)
- [services/api/prisma/rollbacks/20261201120000_pre_phase7_hardening.down.sql](../../services/api/prisma/rollbacks/20261201120000_pre_phase7_hardening.down.sql)
- [services/api/prisma/rollbacks/20261202090000_evidence_version_fill_once.down.sql](../../services/api/prisma/rollbacks/20261202090000_evidence_version_fill_once.down.sql)

**API source and packaging** (8)

- [services/api/src/modules/common/http/trace-context.ts](../../services/api/src/modules/common/http/trace-context.ts)
- [services/api/src/modules/common/identity.ts](../../services/api/src/modules/common/identity.ts)
- [services/api/src/modules/common/rate-limit/rate-limit.ts](../../services/api/src/modules/common/rate-limit/rate-limit.ts)
- [services/api/src/modules/common/report-status.ts](../../services/api/src/modules/common/report-status.ts)
- [services/api/src/modules/common/time.ts](../../services/api/src/modules/common/time.ts)
- [services/api/src/modules/common/uuid.ts](../../services/api/src/modules/common/uuid.ts)
- [services/api/src/modules/metrics/metrics.module.ts](../../services/api/src/modules/metrics/metrics.module.ts)
- [services/api/src/modules/metrics/metrics.service.ts](../../services/api/src/modules/metrics/metrics.service.ts)

**API unit tests** (5)

- [services/api/src/architecture.spec.ts](../../services/api/src/architecture.spec.ts)
- [services/api/src/modules/common/http/trace-context.spec.ts](../../services/api/src/modules/common/http/trace-context.spec.ts)
- [services/api/src/modules/common/rate-limit/rate-limit.spec.ts](../../services/api/src/modules/common/rate-limit/rate-limit.spec.ts)
- [services/api/src/modules/common/time.spec.ts](../../services/api/src/modules/common/time.spec.ts)
- [services/api/src/modules/common/uuid.spec.ts](../../services/api/src/modules/common/uuid.spec.ts)

**API tests** (7)

- [services/api/test/database-hardening.int-spec.ts](../../services/api/test/database-hardening.int-spec.ts)
- [services/api/test/docs-consistency.int-spec.ts](../../services/api/test/docs-consistency.int-spec.ts)
- [services/api/test/evidence-metadata.int-spec.ts](../../services/api/test/evidence-metadata.int-spec.ts)
- [services/api/test/location-time.int-spec.ts](../../services/api/test/location-time.int-spec.ts)
- [services/api/test/observability.int-spec.ts](../../services/api/test/observability.int-spec.ts)
- [services/api/test/rate-limit.int-spec.ts](../../services/api/test/rate-limit.int-spec.ts)
- [services/api/test/security.int-spec.ts](../../services/api/test/security.int-spec.ts)

**Mobile source** (2)

- [apps/mobile/src/features/report/stallWatchdog.ts](../../apps/mobile/src/features/report/stallWatchdog.ts)
- [apps/mobile/src/features/report/time.ts](../../apps/mobile/src/features/report/time.ts)

**Mobile tests** (2)

- [apps/mobile/__tests__/report-time.test.ts](../../apps/mobile/__tests__/report-time.test.ts)
- [apps/mobile/__tests__/stall-fixture.ts](../../apps/mobile/__tests__/stall-fixture.ts)

**Infrastructure (Compose, images, init scripts)** (3)

- [infrastructure/docker/postgres/app-role-grants.sql](../../infrastructure/docker/postgres/app-role-grants.sql)
- [infrastructure/docker/postgres/app-role.sh](../../infrastructure/docker/postgres/app-role.sh)
- [infrastructure/docker/storage-gateway/Dockerfile](../../infrastructure/docker/storage-gateway/Dockerfile)

**Scripts** (8)

- [scripts/audit-gate.mjs](../../scripts/audit-gate.mjs)
- [scripts/check-docs.mjs](../../scripts/check-docs.mjs)
- [scripts/ci-env.sh](../../scripts/ci-env.sh)
- [scripts/db-explain-review.sh](../../scripts/db-explain-review.sh)
- [scripts/gen-api-inventory.mjs](../../scripts/gen-api-inventory.mjs)
- [scripts/restore-verify.sh](../../scripts/restore-verify.sh)
- [scripts/sbom.mjs](../../scripts/sbom.mjs)
- [scripts/verify-migration-rollback.sh](../../scripts/verify-migration-rollback.sh)

**CI, lint and scanning configuration** (4)

- [.github/dependabot.yml](../../.github/dependabot.yml)
- [.github/workflows/ci.yml](../../.github/workflows/ci.yml)
- [.trivyignore.yaml](../../.trivyignore.yaml)
- [eslint.config.mjs](../../eslint.config.mjs)

**Documentation** (31)

- [docs/adr/0012-database-hardening.md](../../docs/adr/0012-database-hardening.md)
- [docs/adr/0013-api-hardening-and-observability.md](../../docs/adr/0013-api-hardening-and-observability.md)
- [docs/adr/0014-media-processing-and-storage-integrity.md](../../docs/adr/0014-media-processing-and-storage-integrity.md)
- [docs/api/api-inventory.md](../../docs/api/api-inventory.md)
- [docs/api/error-handling.md](../../docs/api/error-handling.md)
- [docs/architecture/api-inventory.md](../../docs/architecture/api-inventory.md)
- [docs/architecture/backend-module-design.md](../../docs/architecture/backend-module-design.md)
- [docs/architecture/communication-flow.md](../../docs/architecture/communication-flow.md)
- [docs/architecture/current-architecture.md](../../docs/architecture/current-architecture.md)
- [docs/architecture/service-inventory.md](../../docs/architecture/service-inventory.md)
- [docs/database/backup-restore.md](../../docs/database/backup-restore.md)
- [docs/database/index-review.md](../../docs/database/index-review.md)
- [docs/database/schema-review.md](../../docs/database/schema-review.md)
- [docs/devops/ci-cd.md](../../docs/devops/ci-cd.md)
- [docs/devops/container-security.md](../../docs/devops/container-security.md)
- [docs/devops/deployment-readiness.md](../../docs/devops/deployment-readiness.md)
- [docs/location/gps-and-time.md](../../docs/location/gps-and-time.md)
- [docs/media/evidence-architecture.md](../../docs/media/evidence-architecture.md)
- [docs/media/media-processing.md](../../docs/media/media-processing.md)
- [docs/media/upload-security.md](../../docs/media/upload-security.md)
- [docs/notifications/phase-7-readiness.md](../../docs/notifications/phase-7-readiness.md)
- [docs/observability/observability-architecture.md](../../docs/observability/observability-architecture.md)
- [docs/reviews/pre-phase-7-change-log.md](../../docs/reviews/pre-phase-7-change-log.md)
- [docs/reviews/pre-phase-7-recovery-plan.md](../../docs/reviews/pre-phase-7-recovery-plan.md)
- [docs/reviews/pre-phase-7-review.md](../../docs/reviews/pre-phase-7-review.md)
- [docs/reviews/pre-phase-7-security-report.md](../../docs/reviews/pre-phase-7-security-report.md)
- [docs/reviews/pre-phase-7-test-report.md](../../docs/reviews/pre-phase-7-test-report.md)
- [docs/security/audit-exceptions.json](../../docs/security/audit-exceptions.json)
- [docs/security/privacy-review.md](../../docs/security/privacy-review.md)
- [docs/security/security-review.md](../../docs/security/security-review.md)
- [docs/security/threat-model.md](../../docs/security/threat-model.md)

### Modified (66)

**Database (schema, migrations, rollbacks)** (1)

- [services/api/prisma/schema.prisma](../../services/api/prisma/schema.prisma)

**API source and packaging** (31)

- [services/api/Dockerfile](../../services/api/Dockerfile)
- [services/api/README.md](../../services/api/README.md)
- [services/api/package.json](../../services/api/package.json)
- [services/api/src/app.module.ts](../../services/api/src/app.module.ts)
- [services/api/src/bootstrap.ts](../../services/api/src/bootstrap.ts)
- [services/api/src/config/env.ts](../../services/api/src/config/env.ts)
- [services/api/src/modules/auth/auth.decorators.ts](../../services/api/src/modules/auth/auth.decorators.ts)
- [services/api/src/modules/auth/token-verifier.service.ts](../../services/api/src/modules/auth/token-verifier.service.ts)
- [services/api/src/modules/common/context/request-context.ts](../../services/api/src/modules/common/context/request-context.ts)
- [services/api/src/modules/common/errors.ts](../../services/api/src/modules/common/errors.ts)
- [services/api/src/modules/common/filters/all-exceptions.filter.ts](../../services/api/src/modules/common/filters/all-exceptions.filter.ts)
- [services/api/src/modules/common/http/correlation-id.ts](../../services/api/src/modules/common/http/correlation-id.ts)
- [services/api/src/modules/common/http/request-context.middleware.ts](../../services/api/src/modules/common/http/request-context.middleware.ts)
- [services/api/src/modules/common/logging/logger.config.ts](../../services/api/src/modules/common/logging/logger.config.ts)
- [services/api/src/modules/evidence/evidence-verifier.service.ts](../../services/api/src/modules/evidence/evidence-verifier.service.ts)
- [services/api/src/modules/evidence/evidence.service.ts](../../services/api/src/modules/evidence/evidence.service.ts)
- [services/api/src/modules/evidence/mp4-duration.ts](../../services/api/src/modules/evidence/mp4-duration.ts)
- [services/api/src/modules/evidence/thumbnail.service.ts](../../services/api/src/modules/evidence/thumbnail.service.ts)
- [services/api/src/modules/health/health.controller.ts](../../services/api/src/modules/health/health.controller.ts)
- [services/api/src/modules/locations/locations.repository.ts](../../services/api/src/modules/locations/locations.repository.ts)
- [services/api/src/modules/notifications/notifications.service.ts](../../services/api/src/modules/notifications/notifications.service.ts)
- [services/api/src/modules/prisma/prisma.service.ts](../../services/api/src/modules/prisma/prisma.service.ts)
- [services/api/src/modules/reports/dto/report-request.dto.ts](../../services/api/src/modules/reports/dto/report-request.dto.ts)
- [services/api/src/modules/reports/dto/report-response.dto.ts](../../services/api/src/modules/reports/dto/report-response.dto.ts)
- [services/api/src/modules/reports/evidence-upload.service.ts](../../services/api/src/modules/reports/evidence-upload.service.ts)
- [services/api/src/modules/reports/evidence.controller.ts](../../services/api/src/modules/reports/evidence.controller.ts)
- [services/api/src/modules/reports/report.constants.ts](../../services/api/src/modules/reports/report.constants.ts)
- [services/api/src/modules/reports/reports.controller.ts](../../services/api/src/modules/reports/reports.controller.ts)
- [services/api/src/modules/reports/reports.service.ts](../../services/api/src/modules/reports/reports.service.ts)
- [services/api/src/modules/users/users.service.ts](../../services/api/src/modules/users/users.service.ts)
- [services/api/src/version.ts](../../services/api/src/version.ts)

**API unit tests** (2)

- [services/api/src/config/env.spec.ts](../../services/api/src/config/env.spec.ts)
- [services/api/src/modules/evidence/media-inspection.spec.ts](../../services/api/src/modules/evidence/media-inspection.spec.ts)

**API tests** (4)

- [services/api/test/api.int-spec.ts](../../services/api/test/api.int-spec.ts)
- [services/api/test/global-setup.ts](../../services/api/test/global-setup.ts)
- [services/api/test/helpers.ts](../../services/api/test/helpers.ts)
- [services/api/test/setup-env.ts](../../services/api/test/setup-env.ts)

**Mobile source** (7)

- [apps/mobile/README.md](../../apps/mobile/README.md)
- [apps/mobile/src/features/report/location.ts](../../apps/mobile/src/features/report/location.ts)
- [apps/mobile/src/features/report/media.ts](../../apps/mobile/src/features/report/media.ts)
- [apps/mobile/src/features/report/submission.ts](../../apps/mobile/src/features/report/submission.ts)
- [apps/mobile/src/features/report/submissionTransport.ts](../../apps/mobile/src/features/report/submissionTransport.ts)
- [apps/mobile/src/features/report/types.ts](../../apps/mobile/src/features/report/types.ts)
- [apps/mobile/src/screens/CameraCaptureScreen.tsx](../../apps/mobile/src/screens/CameraCaptureScreen.tsx)

**Mobile tests** (2)

- [apps/mobile/__tests__/report-drafts.test.ts](../../apps/mobile/__tests__/report-drafts.test.ts)
- [apps/mobile/__tests__/report-submission.test.ts](../../apps/mobile/__tests__/report-submission.test.ts)

**Shared packages** (1)

- [packages/api-client/src/index.ts](../../packages/api-client/src/index.ts)

**Infrastructure (Compose, images, init scripts)** (3)

- [infrastructure/docker/docker-compose.yml](../../infrastructure/docker/docker-compose.yml)
- [infrastructure/docker/keycloak/configure.sh](../../infrastructure/docker/keycloak/configure.sh)
- [infrastructure/docker/postgres/Dockerfile](../../infrastructure/docker/postgres/Dockerfile)

**Scripts** (2)

- [scripts/backup.sh](../../scripts/backup.sh)
- [scripts/verify-infra.sh](../../scripts/verify-infra.sh)

**Repository root and configuration** (4)

- [.env.example](../../.env.example)
- [.gitignore](../../.gitignore)
- [package-lock.json](../../package-lock.json)
- [package.json](../../package.json)

**Documentation** (9)

- [CHANGELOG.md](../../CHANGELOG.md)
- [README.md](../../README.md)
- [docs/adr/README.md](../../docs/adr/README.md)
- [docs/api/README.md](../../docs/api/README.md)
- [docs/api/openapi.json](../../docs/api/openapi.json)
- [docs/architecture/overview.md](../../docs/architecture/overview.md)
- [docs/database/README.md](../../docs/database/README.md)
- [docs/security/README.md](../../docs/security/README.md)
- [docs/testing/README.md](../../docs/testing/README.md)

