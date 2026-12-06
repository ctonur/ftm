# Architecture Overview

Status: Phases 1–5 plus the pre-Phase-7 hardening review (2026-12-02). Components marked *planned* do not exist yet.
For the verified, as-built picture read [current-architecture](current-architecture.md), [service-inventory](service-inventory.md) and
[communication-flow](communication-flow.md); this page keeps the target view and the structure of the code.

## Context

Trafik Gözü lets citizens report traffic violations with evidence. Reports are pre-screened by on-premise AI
and **decided by authorised human reviewers**, who may forward them to the competent authority.
The system must run entirely on infrastructure controlled by the operator, with no mandatory cloud dependency.

## Target component view

```
 ┌─────────────────┐        HTTPS (TLS terminated on-prem)
 │  Mobile app      │──────────────────────────────┐
 │  (iOS/Android)   │                              │
 └─────────────────┘                              ▼
 ┌─────────────────┐                   ┌────────────────────┐
 │  Admin web       │──────────────────▶│  API (NestJS)       │──── PostgreSQL + PostGIS
 │  (reviewers)     │                   │  auth, reports,     │      (reports, users, audit)
 └─────────────────┘                   │  status, audit      │
                                        └──────┬──────┬──────┘
                                               │      │ jobs
                              signed upload URL│      ▼
                                        ┌──────▼──────────────┐    ┌─────────────────────┐
                                        │ Media service        │───▶│ AI service (planned) │
                                        │ (planned) hashing,   │    │ local models: plate, │
                                        │ validation, thumbs   │    │ vehicle, candidate   │
                                        └──────┬──────────────┘    │ classification       │
                                               ▼                    │ → SUGGESTIONS only   │
                                        MinIO (S3-compatible)       └─────────────────────┘
                                        private evidence bucket
```

All backend components run on one internal network; only an on-prem reverse proxy will be exposed.

## Report lifecycle

`draft → submitted → (processing) → under_review → approved_for_review | rejected → closed`

There is intentionally **no** automatic-fine state. `processing` is reserved for the future on-prem analysis
pipeline and only attaches advisory results. Every transition after `submitted` requires a human reviewer and is
audit-logged (ADR-0005). `approved_for_review` is an internal pre-review result, not an acceptance by EGM.

## Reporting and media upload flow (Phases 4–5, ADR-0010 / ADR-0011)

```
Mobile (local draft: draft.json + byte copies + SHA-256)     API                          Gateway → MinIO
  1. POST /reports (Idempotency-Key)  ───────────────────────▶ DRAFT + evidence metadata
  2. POST …/evidence/{id}/uploads  ──────────────────────────▶ upload reference + presigned URL(s)
  3. PUT bytes to the presigned URL (no credentials) ─────────────────────────────────▶ <bucket>-uploads (staging)
  4. POST …/uploads/{uid}/complete ──────────────────────────▶ verify size, SHA-256, type, video length
                                                               copy (ETag-pinned) ─────▶ <bucket> (versioned originals)
                                                               record metadata + audit, thumbnail job ─▶ <bucket>-derived
  5. POST /reports/{id}/submit  ─────────────────────────────▶ all verified? → SUBMITTED, tracking code
  6. local draft deleted only after 5 succeeded
```

Devices only ever talk to the **storage gateway** (presigned requests only); MinIO stays on the internal network.
The client engine persists progress after every step (server id, uploaded files, upload references), so a killed app or a
dropped network resumes without duplicates and, for large videos, re-sends only the missing parts.

## What exists (after the pre-Phase-7 hardening)

| Area | State |
|---|---|
| Monorepo (npm workspaces) | Implemented |
| Mobile app (7 screens, tabs) | Implemented; Keycloak login (PKCE), session restore/refresh/logout, My Reports from API |
| Shared types / validation / API client | Implemented; client targets `/api/v1` |
| PostgreSQL + PostGIS, MinIO via Compose | Implemented & verified |
| **API** – NestJS modular monolith, Prisma schema + migrations, Swagger | Implemented & verified (Phase 2) |
| Authentication – Keycloak (OIDC, PKCE), Google brokering (optional), roles CITIZEN/REVIEWER/ADMIN | Implemented & verified (Phase 3, ADR-0009) |
| Citizen reporting: categories (data-driven), drafts, camera/gallery, location, review, idempotent submission, original-evidence upload to MinIO, tracking code | Implemented & verified (Phase 4, ADR-0010); not yet tested on a real device |
| Media upload service: presigned direct upload (single + multipart) via a storage gateway, server-side verification (size, SHA-256, type, duration), separate staging/original/derived buckets, thumbnails, secure downloads | Implemented & verified (Phase 5, ADR-0011); not yet tested on a real device |
| Database hardening: runtime role `tg_api` ≠ owner, append-only audit, immutable verified evidence, UUIDv7, validated coordinates, UTC + original offset, rollback-tested migrations ([ADR-0012](../adr/0012-database-hardening.md)) | Implemented & verified (pre-Phase-7) |
| API hardening and observability: rate limiting, body limit, `no-store`, trace context, Prometheus metrics on an internal port, Keycloak events ([ADR-0013](../adr/0013-api-hardening-and-observability.md)) | Implemented & verified; OpenTelemetry SDK deliberately **not** installed |
| Media integrity: video resolution/FPS, thumbnail sweep, storage versioning; Object Lock / encryption at rest evaluated ([ADR-0014](../adr/0014-media-processing-and-storage-integrity.md)) | Partly implemented; Object Lock, SSE and malware scanning are **not** |
| Encrypted backups and a rehearsed restore into an isolated container; CI workflow; image/dependency scanning; SBOM | Implemented (CI never run on a runner) |
| AI/analysis service, reviewer UI, notifications delivery (design only: [phase-7-readiness](../notifications/phase-7-readiness.md)), admin web, Kubernetes | Not implemented |

## API structure (`services/api`)

Modular monolith (ADR-0007). Request flow:

```
HTTP → pino-http (correlation id, W3C trace id, access log) → RequestContext (AsyncLocalStorage) → JSON body limit
     → helmet / CORS → IpRateLimitGuard → AuthGuard (global: JWT via JWKS, sub → user, @Roles) → UserRateLimitGuard
     → ValidationPipe (DTO whitelist)
     → Controller → Service (transaction: domain rows + status history + audit log)
     → ResponseEnvelopeInterceptor { data, meta }      ← AllExceptionsFilter { error, meta }
     → after commit: NotificationsService (log-only seam)
```

Modules: `auth`, `health`, `users`, `reports` (incl. evidence upload/download endpoints), `evidence` (storage, verification, thumbnails), `locations` (PostGIS raw SQL), `notifications`, `audit`,
`metrics`, `common`, `prisma`. Allowed module dependencies are enforced by a test (`src/architecture.spec.ts`). Details: [services/api/README.md](../../services/api/README.md), [docs/api](../api/README.md),
[docs/database](../database/README.md).

## Mobile app structure (`apps/mobile`)

```
src/
  app/          Expo Router routes (thin re-exports; file = route)
    _layout.tsx         Root Stack + providers (SafeArea, TanStack Query)
    index.tsx           Splash  →  redirects to /home
    (tabs)/_layout.tsx  Bottom tabs: home, reports, profile, settings
    login.tsx           Keycloak login
    report/categories.tsx           Step 1: choose violation (from API)
    report/draft/[id]/index.tsx     Draft editor: evidence, description, location, save/cancel
    report/draft/[id]/camera.tsx    Photo/video capture
    report/draft/[id]/review.tsx    Review, confirm, upload progress
    report/submitted.tsx            Tracking code + disclaimer
  screens/      Screen components (tested directly)
  components/   Reusable UI (Button, Card, ListRow, Logo, Screen, …)
  features/     Feature logic (auth; reports: labels, queries; report: draft storage/store, media, location, submission engine)
  stores/       Zustand stores (client state)
  navigation/   Shared navigator options & tab definitions
  theme/        Design tokens
  lib/          Query client, config
__tests__/      Jest + RNTL tests (outside src/app by design)
```

State split: **server state** → TanStack Query; **client/UI state** → Zustand; **forms** → React Hook Form + Zod
(schemas shared from `@trafik-gozu/validation` so the API can apply identical rules).

## Related decisions

See [docs/adr](../adr/README.md).
