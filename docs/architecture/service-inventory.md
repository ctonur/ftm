# Service inventory

As of 2026-12-02. "Published" means reachable from the host; everything else is only on the internal network `tg_internal` (no internet, no host ports). Dev-ports override (`DEV_PORTS=1`) additionally publishes the API (8080), PostgreSQL (5432) and MinIO (9000/9001) on **127.0.0.1**.

## Running services

| Service | Container | Image | Purpose | Port (internal → published) | Stateful | Depends on | Health |
|---|---|---|---|---|---|---|---|
| API | `tg-api` | `trafik-gozu/api:local` (Node 22, non-root, read-only FS, no npm) | REST API, auth, workflow, upload orchestration, verification, thumbnails | 8080 → (dev only) · metrics 9464 internal | no | postgres, minio, keycloak, api-migrate, db-roles | `GET /api/v1/health` (DB + PostGIS + 3 buckets) |
| Storage gateway | `tg-storage-gateway` | `trafik-gozu/storage-gateway:local` (nginx-unprivileged 1.31.7 + OS updates) | the only device-facing path to object storage; presigned-only | 8080 → **127.0.0.1:9100** | no | minio-init | `/healthz` |
| PostgreSQL + PostGIS | `tg-postgres` | `trafik-gozu/postgres-postgis:17-3` (own build) | application database and Keycloak database | 5432 → (dev only) | **volume `tg_postgres_data`** | – | `pg_isready` + PostGIS |
| MinIO | `tg-minio` | Chainguard `minio` | S3 object storage: originals (versioned), staging, derived | 9000/9001 → (dev only) | **volume `tg_minio_data`** | – | `mc ready local` |
| Keycloak | `tg-keycloak` | `keycloak:26.8.2` (`start-dev` — development mode) | identity provider (OIDC, PKCE, Google brokering), event log | 8080 → **127.0.0.1:8180** | in PostgreSQL (`keycloak` DB) | postgres, keycloak-db-init | `/health/ready` |

## One-shot jobs (run on every `up`, idempotent)

| Job | Purpose |
|---|---|
| `minio-init` | buckets (originals versioned, staging with 1-day lifecycle, derived), the API's and the presign-only MinIO users and policies |
| `keycloak-db-init` | `keycloak` database and non-superuser role |
| `keycloak-config` | default role CITIZEN, test-user passwords, optional Google IdP, **realm event logging** |
| `api-migrate` | `prisma migrate deploy` as the owner role |
| `db-roles` | runtime role `tg_api` and its explicit grants (after every migration) |

## Code and placeholders

| Path | State |
|---|---|
| `services/api` | **implemented** (NestJS modular monolith, 11 modules) |
| `apps/mobile` | **implemented** (login, reporting flow, drafts, uploads, My Reports) |
| `packages/shared-types`, `validation`, `api-client` | implemented |
| `services/ai-service` | **placeholder README only** — the Python FastAPI service is not implemented |
| `services/media-service` | placeholder README only — superseded by the in-API evidence module; see [media-processing](../media/media-processing.md) (worker decision) |
| `apps/admin-web` | placeholder README only |
| `infrastructure/kubernetes` | placeholder only ([deployment-readiness](../devops/deployment-readiness.md)) |

## External services

| Service | Used for | When |
|---|---|---|
| Google Identity | "Sign in with Google", brokered by Keycloak (the only container with outbound access) | only if configured with real OAuth credentials (never exercised end to end) |
| FCM / APNs | push notifications | Phase 7, not implemented |

## Identities (who holds which credential)

| Identity | Holds | Used by |
|---|---|---|
| PostgreSQL owner (`POSTGRES_USER`, superuser in this bootstrap) | schema ownership | `api-migrate`, `db-roles`, operators |
| PostgreSQL runtime (`POSTGRES_API_USER`) | DML only | API |
| MinIO root | everything | `minio-init` only |
| MinIO API user | originals/staging/derived read-write, no version deletion, no bypass | API (server-side operations) |
| MinIO presign user | `PutObject` staging, `GetObject` originals/derived | API signs URLs with it; devices only ever see the signed URLs |
| Keycloak admin / DB role | realm administration / its own database | operators / Keycloak |
