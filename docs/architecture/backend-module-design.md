# Backend module design (NestJS modular monolith)

Review date: 2026-12-02 · Code: `services/api/src` · Decision: [ADR-0007](../adr/0007-backend-nestjs-modular-monolith.md), hardening decisions [ADR-0012](../adr/0012-database-hardening.md), [ADR-0013](../adr/0013-api-hardening-and-observability.md).

## 1. Principle

One deployable NestJS application, divided into modules with explicit, **machine-checked** dependencies. No module is split into a microservice: the report, its evidence, the audit trail and the status
history change in the same database transaction, one team owns them, and there is one release cadence — a network boundary would only add failure modes. A part leaves the monolith only when a measured
reason exists (§6). The AI service stays independent from the start (ADR-0003/0005, not yet built).

## 2. Modules

| Module | Responsibility | Exposes | Depends on | Tests |
|---|---|---|---|---|
| `prisma` | database client (`pg` pool, `DATABASE_POOL_MAX`) | `PrismaService` (global) | – | all integration tests |
| `metrics` | Prometheus registry, internal `/metrics` server, HTTP duration middleware | `MetricsService` (global) | – | `observability.int-spec` |
| `common` | cross-cutting: error envelope + filter, response interceptor, correlation/trace context, logging config, pagination, **rate limiting**, UUIDv7, time parsing, identity/status vocabulary | filters, decorators, `AppException`, `ErrorCode` | `metrics` | `common.spec`, `rate-limit.spec`, `uuid.spec`, `time.spec`, `trace-context.spec`, `rate-limit.int-spec` |
| `audit` | append-only audit trail writer | `AuditService` | `common`, `prisma` | `database-hardening`, `security` |
| `users` | Keycloak `sub` ↔ user row, just-in-time provisioning | `UsersService` | `common`, `prisma` | `auth.int-spec` |
| `auth` | JWT validation (JWKS), global guard, `@Public`, `@Roles`, `GET /me` | `AuthGuard`, `TokenVerifierService`, decorators | `common`, `users` | `auth.int-spec`, `auth-keycloak.int-spec` |
| `locations` | PostGIS access (validated points, provenance) | `LocationsRepository` | `prisma` | `location-time.int-spec` |
| `evidence` | object storage (3 buckets, presigning, multipart), verification (size/hash/type/duration/resolution), thumbnails, media parsing | `EvidenceStorageService`, `EvidenceVerifierService`, `ThumbnailService`, `EvidenceService` | `audit`, `common`, `metrics`, `prisma` | `media-upload`, `signed-url-expiry`, `evidence-metadata`, `media-inspection.spec` |
| `notifications` | status-change seam (log only today; Phase 7 target) | `NotificationsService` | `common` | – |
| `reports` | report workflow, categories, evidence endpoints and upload orchestration, status policy | controllers: reports, evidence, categories | `audit`, `auth`, `common`, `evidence`, `locations`, `metrics`, `notifications`, `prisma` | `api`, `reporting`, `security`, `media-upload`, `location-time`, … |
| `health` | liveness/readiness (database, PostGIS, three buckets) | `GET /health`, `/health/live` | `auth`, `common`, `evidence`, `prisma` | `api.int-spec`, `infra:verify` |

```mermaid
graph LR
  reports --> evidence & locations & notifications & audit & auth & common & metrics & prisma
  health --> evidence & auth & common & prisma
  evidence --> audit & common & metrics & prisma
  auth --> users & common
  users --> common & prisma
  audit --> common & prisma
  notifications --> common
  locations --> prisma
  common --> metrics
```

**Enforced, not just drawn:** `src/architecture.spec.ts` reads the source and fails if a module depends on one that is not in its allowed list, if a cycle appears, or if anything below `reports` depends on `reports`.
(Before this review three type-level cycles existed — `auth ↔ users`, `notifications ↔ reports`, `common ↔ auth` — removed by moving the shared vocabulary into `common/identity.ts` and `common/report-status.ts`.)

## 3. Request pipeline (order matters and is tested)

```
HTTP → helmet · no-store header · JSON body limit (100 kB) · pino-http (correlation id, W3C trace context)
     → RequestContext (AsyncLocalStorage: correlation id, trace id, ip) · HttpMetrics (duration by route PATTERN)
     → guard 1  IpRateLimitGuard        per IP, all routes, BEFORE tokens are verified
     → guard 2  AuthGuard               JWT via JWKS (alg allow-list, iss, aud, exp, typ, sub), user provisioning, @Roles
     → guard 3  UserRateLimitGuard      per user and route; "write" budget for expensive routes
     → ValidationPipe                   whitelist + forbidNonWhitelisted + transform; ids parsed as UUID
     → controller → service (DB transaction: rows + status history + audit) → ResponseEnvelopeInterceptor { data, meta }
     ← AllExceptionsFilter { error, meta }      after commit: notifications, metrics, thumbnail job
```

Guard order follows module import order in `AppModule` (`IpRateLimitModule` before `AuthModule` before `UserRateLimitModule`); `rate-limit.int-spec` proves it (unauthenticated floods get `401` then `429`, authenticated callers are limited per user).

## 4. Rules the code follows (review result)

| Rule | State |
|---|---|
| Constructor injection only; providers exported explicitly; no module reaches into another's files except through its exports | **PASS** (architecture test) |
| DTOs validated centrally; unknown properties rejected; ids are UUIDs | **PASS** (tested: mass-assignment, injection, traversal inputs) |
| One envelope for success and error; stable error codes; correlation + trace id on every response | **PASS** ([error-handling](../api/error-handling.md)) |
| URI versioning `/api/v1`; OpenAPI generated from the code; snapshot and inventory checked in CI | **PASS** (`docs-consistency.int-spec`, `docs:check`) |
| Pagination, filtering, sorting validated; stable order (tie-break by id) | **PASS** — offset pagination only (see WARNING B4) |
| Idempotency where a retry is natural: create (key), submit, complete, reads, deletes | **PASS** |
| No external I/O (MinIO/S3) inside a database transaction; claims via atomic `UPDATE … WHERE state` | **PASS** (reviewed every `$transaction`) |
| Authorization = role **and** ownership; other users' objects answer 404 | **PASS** (IDOR matrix over every object operation) |
| Business rules live in services/policies, not controllers; the status machine is one table (`STATUS_TRANSITIONS`) | **PASS** |
| Runtime database identity is a least-privilege role | **PASS** (the integration tests run as one) |

## 5. Findings

| # | Finding | Class | Note |
|---|---|---|---|
| B1 | The `reports` module is large (≈ 2 100 lines) and mixes three concerns: report workflow, categories, evidence upload orchestration (`EvidenceUploadService`, 690 lines) | **WARNING** | candidate split *inside the monolith*: an `uploads` module owning `EvidenceUploadService` + `EvidenceController`, depending on `evidence` and `reports`' read model. Not done now: no defect, high churn, and Phase 7 needs the code stable |
| B2 | Type-level module cycles | **PASS** (fixed) | architecture test prevents regressions |
| B3 | Process-local state: rate-limit counters, 30 s category cache, in-flight thumbnail jobs | **WARNING** | correct for one instance; with replicas the limits multiply (see [deployment-readiness](../devops/deployment-readiness.md)) |
| B4 | Offset pagination degrades on deep pages (41–51 ms at offset 20 000) | **WARNING** | keyset pagination with the reviewer UI ([index-review](../database/index-review.md) I1) |
| B5 | `NotificationsService` is a log-only seam called after commit; no persistence or retry | **WARNING** | by design until Phase 7 ([phase-7-readiness](../notifications/phase-7-readiness.md)) |
| B6 | Thumbnail generation runs in the API process | **WARNING** | durable (DB-backed sweep re-queues interrupted jobs) but shares CPU/memory with request handling; extraction criteria in §6 and [media-processing](../media/media-processing.md) |
| B7 | API throughput/latency under concurrent load | **NOT VERIFIED** | no load test was run; database plans were measured ([index-review](../database/index-review.md)) |
| B8 | Graceful shutdown: `enableShutdownHooks()` is on, so Prisma disconnects, the metrics server closes and in-flight thumbnail jobs are awaited; request draining on `SIGTERM` was not load-tested | **PASS** (hooks) / **NOT VERIFIED** (draining under load) |

## 6. When something leaves the monolith

| Candidate | Trigger | Shape |
|---|---|---|
| Media processing worker | video transcoding/thumbnails, ClamAV, or processing latency affecting API p95; memory spikes from decoding large images | same codebase and image, different entry point; PostgreSQL (`processing_status`) is already the queue; separate container with its own resource limits |
| Notification worker (Phase 7) | push delivery with retries must not share the request path | same pattern: outbox table + worker |
| AI service | always separate (Python/FastAPI, GPU, on-prem models) | HTTP/queue contract, advisory results only |
| Reviewer console API | only if its scaling or release cadence diverges | stays a module until then |
