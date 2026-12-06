# services/api – Trafik Gözü REST API

NestJS 12 · Node 22 LTS · TypeScript (ESM) · Prisma 7 · PostgreSQL + PostGIS · Swagger · Jest + Supertest.
Design: [ADR-0007](../../docs/adr/0007-backend-nestjs-modular-monolith.md). API reference: [docs/api](../../docs/api/README.md).

## Layout

```
prisma/
  schema.prisma            data model (9 tables incl. violation_categories, evidence_uploads/derivatives; UUIDv7 defaults)
  migrations/              versioned, additive SQL (prisma migrate deploy)
  rollbacks/               tested down-scripts, one per hardening migration (scripts/verify-migration-rollback.sh)
prisma.config.ts           Prisma 7 CLI config (DATABASE_URL from env)
src/
  main.ts / bootstrap.ts   entry + shared HTTP pipeline (prefix, versioning, validation, helmet, CORS, Swagger)
  app.module.ts            modular-monolith root
  config/env.ts            validated environment (app refuses to start on invalid config)
  generated/prisma/        generated client (git-ignored; `prisma generate`)
  modules/
    common/                envelope, errors, exception filter, correlation + W3C trace id, request context, logging, pagination, rate limiting, UUIDv7, time helpers, report-status table
    prisma/                PrismaService (pg driver adapter)
    health/                GET /health (database, PostGIS, storage), /health/live
    auth/                  OIDC bearer-token validation (jose/JWKS), global AuthGuard, @Public/@Roles, GET /me (ADR-0009)
    users/                 users ↔ Keycloak `sub` mapping, just-in-time provisioning
    reports/               reports + evidence + categories controllers, idempotent create, EvidenceUploadService (authorize/resume/complete/abort/download), submit, cancel, status policy (ADR-0010, ADR-0011)
    evidence/              evidence metadata, EvidenceStorageService (3 buckets, presigning, multipart), EvidenceVerifierService (size, SHA-256, magic bytes, mp4 duration, ETag-pinned promotion), ThumbnailService (sharp, with a database-backed sweep for interrupted jobs); video resolution/FPS are read from the container too
    locations/             PostGIS repository (raw parameterised SQL, validated `tg_point()`, provenance)
    metrics/               Prometheus registry + internal metrics server (port 9464, never routed publicly)
    notifications/         status-change seam (log only for now)
    audit/                 append-only audit trail
test/                      integration tests (*.int-spec.ts) against a real *_test database
```

## Run

```bash
# In Docker/Podman (recommended) – from repo root:
npm run infra:up                      # postgres, minio (+ minio-init), keycloak, api-migrate, api
DEV_PORTS=1 scripts/compose.sh up -d  # expose API on 127.0.0.1:8080 → http://127.0.0.1:8080/api/docs

# On the host (hot reload) – needs DEV_PORTS=1 for the database:
export DATABASE_URL=postgresql://<user>:<pass>@127.0.0.1:5432/<db>
export AUTH_OIDC_ISSUER=http://localhost:8180/realms/trafik-gozu   # JWKS defaults to <issuer>/protocol/openid-connect/certs
export STORAGE_ENDPOINT=http://127.0.0.1:9000 STORAGE_ACCESS_KEY=$MINIO_API_USER STORAGE_SECRET_KEY=$MINIO_API_PASSWORD
npm run start:dev -w @trafik-gozu/api
# tokens for testing: docs/security/authentication.md#getting-a-token-for-curl--swagger-dev-only
```

## Environment

| Variable | Default | Notes |
|---|---|---|
| `DATABASE_URL` | – (required) | `postgresql://…` |
| `PORT` | 8080 | |
| `NODE_ENV` | development | `development` / `test` / `production` |
| `LOG_LEVEL` | info | pino level |
| `LOG_PRETTY` | false | human-readable logs (dev only; `start:dev` sets it; `pino-pretty` is not in the production image) |
| `SWAGGER_ENABLED` | true (false when `NODE_ENV=production`) | explicit value wins; `false` removes `/api/docs` |
| `CORS_ORIGINS` | – | comma-separated; empty = CORS off |
| `AUTH_OIDC_ISSUER` | – (required) | exact token `iss`; `https://` required in production |
| `AUTH_OIDC_AUDIENCE` | trafik-gozu-api | required `aud` |
| `AUTH_OIDC_JWKS_URI` | `<issuer>/protocol/openid-connect/certs` | internal JWKS URL in containers |
| `AUTH_CLOCK_TOLERANCE_SECONDS` | 30 | |
| `STORAGE_ENDPOINT` | – (required) | S3/MinIO URL, e.g. `http://minio:9000` |
| `STORAGE_BUCKET` | tg-evidence | private, versioned evidence bucket |
| `STORAGE_ACCESS_KEY` / `STORAGE_SECRET_KEY` | – (required) | least-privilege API user (`MINIO_API_*` in `.env`), never the MinIO root |
| `STORAGE_REGION` | us-east-1 | fixed region → presigned URLs are computed offline |
| `STORAGE_PUBLIC_ENDPOINT` | – (required) | storage gateway URL **as seen by devices** (presigned URLs are signed for this host), e.g. `http://localhost:9100` |
| `STORAGE_PRESIGN_ACCESS_KEY` / `STORAGE_PRESIGN_SECRET_KEY` | – (required) | presign-only MinIO user (`MINIO_PRESIGN_*` in `.env`): PUT staging, GET originals/derived, nothing else |
| `STORAGE_UPLOADS_BUCKET` / `STORAGE_DERIVED_BUCKET` | `<bucket>-uploads` / `<bucket>-derived` | staging and thumbnail buckets |
| `UPLOAD_URL_TTL_SECONDS` | 900 | lifetime of a presigned upload URL |
| `UPLOAD_SESSION_TTL_SECONDS` | 86400 | lifetime of an upload reference (URLs can be re-issued until then) |
| `DOWNLOAD_URL_TTL_SECONDS` | 300 | lifetime of a presigned download URL |
| `UPLOAD_PART_SIZE_BYTES` | 16777216 | multipart part size (min 5 MiB); the gateway body cap must be ≥ this |
| `UPLOAD_REQUEST_TIMEOUT_MS` | 1200000 | Node `server.requestTimeout` (large video uploads on slow networks) |
| `DATABASE_POOL_MAX` | 10 | connections per API instance; keep instances × this below the server's `max_connections` |
| `RATE_LIMIT_ENABLED` | true | `false` only for load tests |
| `RATE_LIMIT_IP_PER_MINUTE` | 600 | all routes per client IP, checked before authentication |
| `RATE_LIMIT_USER_PER_MINUTE` | 120 | per authenticated user and route |
| `RATE_LIMIT_WRITE_PER_MINUTE` | 30 | per user for expensive routes (create report, upload/download authorization, `complete`) |
| `TRUST_PROXY_HOPS` | 0 | reverse proxies whose `X-Forwarded-For` is trusted – **must equal the real hop count** (ingress = 1) |
| `REQUEST_BODY_LIMIT` | 100kb | JSON body cap (`413`); evidence bytes never travel as JSON |
| `METRICS_PORT` / `METRICS_HOST` | 9464 / 127.0.0.1 | Prometheus `/metrics` on its own port; `0` disables; containers bind 0.0.0.0 on the internal network only |
| `MEDIA_SWEEP_INTERVAL_MS` | 60000 | re-queues interrupted thumbnail jobs; `0` disables |

**Database identity:** `DATABASE_URL` must use the **runtime role** (`POSTGRES_API_USER`, default `tg_api`) – not the owner. Migrations and grants run in the `api-migrate` and `db-roles` jobs with the owner role ([ADR-0012](../../docs/adr/0012-database-hardening.md)). A new table needs an entry in `infrastructure/docker/postgres/app-role-grants.sql`.

## Test

```bash
npm run test -w @trafik-gozu/api          # unit tests (no database)
npm run test:api:integration               # from repo root; needs DEV_PORTS=1 stack (PostGIS, MinIO test bucket, Keycloak)
npm run e2e:report                         # from repo root; full reporting + media flow against the running containers (needs DEV_PORTS=1)
npm run typecheck -w @trafik-gozu/api
npm run lint                               # from repo root
```

The production image contains only production dependencies (`prod-deps` stage of the [Dockerfile](Dockerfile)); `src/architecture.spec.ts` enforces which modules may import which.
