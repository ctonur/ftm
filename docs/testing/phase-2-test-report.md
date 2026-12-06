# Phase 2 – Test Report (Backend & REST API)

- Date: 2026-11-15
- Environment: macOS (Apple Silicon), Node 22.23, npm 10.9, Podman 6.1 + docker-compose 5.7
- Stack: NestJS 12.5, Prisma 7.10 (`@prisma/adapter-pg`), PostgreSQL 17 + PostGIS 3.7, Jest 30.5 (ESM, @swc/jest), Supertest 7.3
- All numbers come from one clean run: `rm -rf node_modules … && npm ci`, then every check below.

## Summary

| # | Requirement | Result | Evidence |
|---|---|---|---|
| 1 | Health endpoint | ✅ | `GET /api/v1/health` → 200 with DB + PostGIS status; liveness `/health/live`; manual negative test: Postgres stopped → **503** `SERVICE_UNAVAILABLE`, liveness still 200, recovers automatically after restart |
| 2 | Successful report creation | ✅ | POST creates report + PostGIS point + evidence metadata + status history + audit row in one transaction (verified in DB) |
| 3 | Invalid request rejection | ✅ | 14 validation cases (each with `field` in `details`), malformed JSON, unknown properties, and "nothing persisted" check |
| 4 | Report retrieval | ✅ | GET by id (reporter and reviewer) and list |
| 5 | Report not found | ✅ | Unknown id → 404 `REPORT_NOT_FOUND`; other citizen's report → 404 (no probing); non-UUID → 400 |
| 6 | Database connection | ✅ | Integration test + health check + API container health check |
| 7 | Database migrations | ✅ | Global setup runs real `prisma migrate deploy` on an empty schema; `migrate status` up to date; **no drift** (`migrate diff --exit-code` empty); Compose `api-migrate` job applies to dev DB |
| 8 | Pagination | ✅ | page/pageSize meta, stable ordering across pages, default values, empty page past the end, invalid params → 400 |
| 9 | API validation | ✅ | Global ValidationPipe (whitelist + forbidNonWhitelisted), query DTOs, UUID params, domain checks (incident time window) |
| 10 | Swagger availability | ✅ | `/api/docs` UI + `/api/docs/openapi.json` (paths, methods, schemas asserted); disabled with `SWAGGER_ENABLED=false` → 404 |
| 11 | Integration tests | ✅ | **65/65**, real AppModule + production pipeline + real PostGIS DB; passes in default and reversed file order |
| – | Unit tests | ✅ | API **23/23**; mobile **40/40** (unchanged app, updated api-client tests) |
| – | TypeScript | ✅ | `npm run typecheck` (mobile, api, packages) and API test files: exit 0 |
| – | Docker Compose integration | ✅ | `infra:verify` **16/16** (incl. migration job, API health in-network, OpenAPI served, non-root, no host ports, no outbound internet, persistence) |
| – | Secrets | ✅ | `check:secrets` 163 files, 0 findings |

Integration coverage (src, excluding generated code): **91.7 % lines**, 89.9 % statements, 72.8 % branches, 94.2 % functions.

## Integration tests (`services/api/test`)

```
database.int-spec.ts (8)
  ✓ connects and has PostGIS available
  ✓ prisma reports the schema as up to date
  ✓ migrated database has no drift from schema.prisma
  ✓ creates all entity tables with UUID primary keys
  ✓ stores locations as PostGIS geography(Point,4326) with a GiST index
  ✓ has no binary (bytea) columns – media live in object storage
  ✓ enforces the evidence SHA-256 format at the database level
  ✓ audit_logs is append-only (UPDATE, DELETE and TRUNCATE blocked)
api.int-spec.ts (56)
  health (2) · correlation ids & response format (5) · auth placeholder (2)
  POST /reports (3) · request validation (14 incl. 9 parameterised field cases)
  GET /reports/:id (5) · GET /reports pagination & filtering (14 incl. 6 invalid-query cases)
  PATCH /reports/:id (11: content edit, 409 version conflict, required fields, full review flow with history+audit,
                      citizen forbidden, 422 invalid transition, AI status forbidden, content lock after review,
                      reviewer can't edit content, 404s, rollback on failure)
  Swagger / OpenAPI (2)
swagger-disabled.int-spec.ts (1)
```

## Unit tests (`services/api/src/**/*.spec.ts`)

- Status policy (8): no fine status, reviewer-only decisions, system-only AI status, invalid transitions, reason required, terminal `closed`.
- Contract (4): API categories/statuses equal `packages/shared-types`; DB enums round-trip; `APP_VERSION` = package.json.
- Env validation (4): defaults, required `DATABASE_URL`, PORT bounds, **dev identity header refused in production**.
- Common (7): correlation-id sanitising (log-injection guard), pagination defaults/bounds, totalPages, storage key, error-field parsing.

## Infrastructure (`npm run infra:verify`)

```
✓ postgres, minio and api report healthy        ✓ migration job completed (prisma migrate deploy)
✓ pg_isready                                    ✓ migrations recorded in _prisma_migrations
✓ extensions postgis, pgcrypto, citext          ✓ GET /api/v1/health → 200, database up
✓ PostGIS spatial query works (3.7.0)           ✓ OpenAPI document served
✓ mc ready local                                ✓ api runs as non-root user
✓ evidence bucket exists with private access    ✓ no host ports published
✓ tg_internal network is internal               ✓ no outbound internet from containers
✓ containers were recreated                     ✓ data survived restart (named volume)
Result: 16 passed, 0 failed
```

Manual end-to-end against the container (dev-ports): health OK, report create → `TG-2026-000001`, list with
pagination meta, Swagger 200, API bound to 127.0.0.1 only. Smoke data was removed afterwards (its audit row remains,
by design).

## Issues found and fixed during Phase 2

| Issue | Fix |
|---|---|
| Prisma `extensions` in datasource requires a preview feature | Extensions created in the initial migration instead |
| Row-level trigger doesn't stop `TRUNCATE audit_logs` | Added statement-level `BEFORE TRUNCATE` trigger (tested) |
| Request log lines lacked the correlation id | `quietReqLogger` + `customAttributeKeys.reqId` (verified in logs) |
| API container crash-looped (`pino-pretty` missing in prod image) **and exited 0**, hiding the failure | Pretty logs opt-in via `LOG_PRETTY`; `main.ts` now exits 1 on startup failure |
| Podman OCI images ignore Dockerfile `HEALTHCHECK` | Health check defined in Compose |
| Missing `location` object not reported as a validation error | `@IsDefined()` + `@IsObject()` |
| Whitelist errors reported field as "property" | Parser handles "property X should not exist" |
| Swagger-disabled test leaked env into other files | Moved to its own test file; env reset per file; order-independence verified |
| Secret scanner flagged placeholder DB URL in `prisma.config.ts` | Placeholder without credentials (rule not weakened) |
| `api-client` targeted non-existent endpoints | Rewritten for `/api/v1`, envelope unwrapping, error codes |

## Not done / limitations

- **Authentication** is not implemented; a temporary, spoofable `X-User-Id` header (off by default, refused in
  production) stands in (ADR-0008). Highest-priority follow-up.
- No rate limiting; no media upload (evidence = metadata, `pending_upload`); notifications only logged.
- The mobile app is not yet connected to the API (it has no authentication to call it with).
- Integration tests need the DB reachable from the host (`DEV_PORTS=1`); no CI pipeline yet.
- Load/performance testing not done.

## Reproduce

```bash
npm ci
npm run typecheck && npm test
npm run infra:up && npm run infra:verify
DEV_PORTS=1 scripts/compose.sh up -d
npm run test:api:integration
scripts/compose.sh up -d --remove-orphans     # back to isolated
npm run check:secrets
```
