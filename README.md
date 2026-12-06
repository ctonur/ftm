# Trafik Gözü

Citizen traffic-violation reporting platform for Android and iOS. **On-premise first, cloud-independent.**

Citizens will be able to register, report violations with photo/video evidence, GPS location and incident time,
and track the status of their reports. On-premise AI will *assist* reviewers (plate / vehicle detection,
candidate classification). **AI never issues fines or makes legal decisions. A human always decides.**

> **Current state: Phases 1–5 plus the pre-Phase-7 architecture hardening review** (database role separation and constraints,
> API rate limiting and observability foundation, evidence/media integrity, security and privacy review, CI and
> container hardening). **The repository contains no Phase 6** (its CHANGELOG ends at 0.5.0 before this review).
> **Phase 7 (notifications) has not been started** and waits for explicit approval; its design and open decisions are in
> [docs/notifications/phase-7-readiness.md](docs/notifications/phase-7-readiness.md).
> Start with the [pre-Phase-7 review](docs/reviews/pre-phase-7-review.md) (verdict, findings, risks), then
> [CHANGELOG.md](CHANGELOG.md) and the test reports ([Phase 1](docs/testing/phase-1-test-report.md),
> [2](docs/testing/phase-2-test-report.md), [3](docs/testing/phase-3-test-report.md),
> [4](docs/testing/phase-4-test-report.md), [5](docs/testing/phase-5-test-report.md),
> [pre-Phase-7](docs/reviews/pre-phase-7-test-report.md)) for exactly what is and isn't done.

## Repository layout

```
apps/
  mobile/            React Native + Expo app (Keycloak login, reporting flow with drafts/camera/gallery, My Reports)
  admin-web/         Reviewer console (placeholder)
services/
  api/               NestJS REST API + Prisma/PostGIS + evidence upload to MinIO
  ai-service/        On-prem evidence analysis (placeholder)
  media-service/     Evidence ingestion (placeholder)
packages/
  shared-types/      Shared domain types
  validation/        Shared Zod schemas
  api-client/        Typed fetch client for /api/v1
infrastructure/
  docker/            Docker Compose: PostgreSQL+PostGIS, MinIO (+ bucket/policy init), storage gateway (nginx), Keycloak, API (+ realm/config, migration and database-role jobs)
  kubernetes/        On-prem manifests (placeholder)
docs/                architecture, ADRs, api, database, media, location, security, devops, observability, notifications, testing, reviews
scripts/             repo tooling (compose wrapper, infra verification, API tests, e2e check, secret scanner, backup/restore/rollback verification, audit gate, SBOM, docs checker)
```

## Prerequisites

- Node.js ≥ 20 (tested with 22) and npm ≥ 10
- Docker Engine + Compose v2, **or** Podman + `docker-compose` (tested with Podman 6 on Apple Silicon)
- For running on devices: Expo Go, or Xcode (iOS Simulator) / Android Studio (emulator)

## Quick start

```bash
npm install                        # installs all workspaces

# Mobile app
npm run mobile                     # starts Metro; press i (iOS) / a (Android), or scan QR with Expo Go

# Local infrastructure (Docker or Podman – auto-detected by scripts/compose.sh)
cp .env.example .env               # then replace every CHANGE_ME (e.g. `openssl rand -hex 24`)
npm run infra:up                   # builds images; starts Postgres, MinIO, Keycloak, runs migrations, starts the API
npm run infra:verify               # health, PostGIS, buckets (private, versioned, staging/derived), MinIO users' limits, storage gateway, migrations, API, Keycloak, isolation, persistence
npm run infra:ps
npm run infra:down                 # stop (data kept in named volumes)
```

Services are on an **internal-only network with no host ports and no outbound internet**. Exception: Keycloak's
login pages are published on `127.0.0.1:8180` (browsers/phones must reach them) and Keycloak has outbound access
for Google brokering. To reach the other services from
the host during development, enable the loopback-only override (note: while active, containers also regain
outbound access – revert afterwards):

```bash
DEV_PORTS=1 scripts/compose.sh up -d        # API 127.0.0.1:8080, Postgres :5432, MinIO :9000/9001 (the storage gateway on :9100 is always published on loopback)
scripts/compose.sh up -d --remove-orphans   # back to fully isolated
```

**Existing `.env` files need the variables added by the hardening review** (see `.env.example`): `POSTGRES_API_USER` / `POSTGRES_API_PASSWORD` (the API now connects with a least-privilege role; the owner role is used only by the migration and `db-roles` jobs), `BACKUP_PASSPHRASE`, and optionally `API_RATE_LIMIT_IP_PER_MINUTE` / `_USER_PER_MINUTE` / `_WRITE_PER_MINUTE` and `API_TRUST_PROXY_HOPS` (all have defaults). Details: [ADR-0012](docs/adr/0012-database-hardening.md), [ADR-0013](docs/adr/0013-api-hardening-and-observability.md).

If a port is taken on your machine, change `API_HOST_PORT` / `POSTGRES_HOST_PORT` / `MINIO_API_HOST_PORT` / `MINIO_CONSOLE_HOST_PORT` in `.env`.

### Authentication & API

- Keycloak: <http://localhost:8180> (admin: `KC_BOOTSTRAP_ADMIN_*` from `.env`), realm `trafik-gozu`.
- Test accounts `vatandas@` / `inceleme@` / `yonetici@trafikgozu.local` – passwords in your `.env`.
- With `DEV_PORTS=1`: Swagger UI at <http://127.0.0.1:8080/api/docs>; all endpoints except health/docs need a
  Keycloak bearer token.
- Google login is optional and needs your own OAuth client.

### Reporting a violation (Phase 4)

In the app: **Bildir → Yanlış Park → photo/video (camera or gallery) → optional description → location → Devam →
Onayla ve gönder** → tracking number (e.g. `TG-2026-000042`). Drafts are saved on the device and survive restarts;
an interrupted submission resumes without duplicates. Originals (with EXIF) are uploaded unchanged and verified by
SHA-256. Receiving a report does **not** mean it was accepted by EGM. Flow and endpoints:
[docs/api](docs/api/README.md#reporting-and-media-upload-flow-phases-45-adr-0010-adr-0011), [ADR-0010](docs/adr/0010-reporting-workflow-evidence-preservation.md).

### Media upload (Phase 5)

Photos and videos go **directly to MinIO** with short-lived presigned URLs (15 min); the app never holds storage credentials. Devices reach MinIO only through
the storage gateway (`STORAGE_PUBLIC_URL`, default `http://localhost:9100`, loopback). The API verifies every upload (size, SHA-256, file type, video length) before it
becomes evidence; originals stay byte-identical, thumbnails are separate. Flow and `curl` example: [docs/api](docs/api/README.md#reporting-and-media-upload-flow-phases-45-adr-0010-adr-0011),
design: [ADR-0011](docs/adr/0011-direct-media-upload-signed-urls.md). **Existing `.env` files need `MINIO_PRESIGN_USER` / `MINIO_PRESIGN_PASSWORD`** (see `.env.example`).

Everything (test users, getting a token, Google Cloud Console setup, phones): [docs/security/authentication.md](docs/security/authentication.md).

## Quality checks

```bash
npm run lint                       # ESLint (flat config), zero warnings allowed
npm run typecheck                  # tsc across all workspaces
npm test                           # unit tests: mobile (Jest + RNTL) + API (Jest), no database needed
npm run test:api:integration       # API integration tests (Supertest + real PostGIS test DB + real Keycloak + MinIO; needs DEV_PORTS=1; add -- --coverage)
npm run e2e:report                 # reporting + media flow against the running stack (PKCE login → API → gateway → MinIO byte check; needs DEV_PORTS=1)
npm run auth:verify-google         # Google identity-provider wiring check (works without real credentials)
npm run infra:verify               # infrastructure checks: roles/privileges/triggers, limits, metrics, gateway, Keycloak, isolation, persistence
npm run check:secrets              # scan for committed secrets
npm run audit:gate                 # npm audit with time-boxed, reasoned exceptions (docs/security/audit-exceptions.json)
npm run docs:check                 # required documents, links/anchors, ADR index, API inventory freshness
npm run sbom                       # CycloneDX SBOM → artifacts/ (git-ignored)
npm run doctor -w @trafik-gozu/mobile   # expo-doctor
```

### Backup, restore and migration safety

```bash
npm run backup                     # encrypted (AES-256 + PBKDF2) database + evidence + source snapshot → backups/ (git-ignored)
npm run backup:verify              # new backup, restored into a throw-away container and checked (15 checks incl. evidence hashes)
npm run migration:rollback-check -- <migration_name>   # applies a migration to a restored copy, rolls it back, compares schemas
```

Procedures, limits and the recovery plan used for the hardening review: [docs/database/backup-restore.md](docs/database/backup-restore.md),
[docs/reviews/pre-phase-7-recovery-plan.md](docs/reviews/pre-phase-7-recovery-plan.md). CI definition (not yet run on a runner): [docs/devops/ci-cd.md](docs/devops/ci-cd.md).

## Principles

- Local development first; on-premise deployment target; no mandatory cloud services.
- **No OpenAI, Anthropic or other external AI inference APIs.** All AI runs on self-hosted infrastructure.
- Security & privacy by design (KVKK). See [SECURITY.md](SECURITY.md) and [docs/security](docs/security/README.md).

## Documentation

- [Pre-Phase-7 review](docs/reviews/pre-phase-7-review.md) · [test report](docs/reviews/pre-phase-7-test-report.md) · [security report](docs/reviews/pre-phase-7-security-report.md) · [change log](docs/reviews/pre-phase-7-change-log.md)
- Architecture: [overview](docs/architecture/overview.md) · [current architecture](docs/architecture/current-architecture.md) · [service inventory](docs/architecture/service-inventory.md) · [communication flows](docs/architecture/communication-flow.md) · [backend module design](docs/architecture/backend-module-design.md) · [API inventory](docs/architecture/api-inventory.md)
- [Architecture Decision Records](docs/adr/README.md)
- Data and media: [database](docs/database/README.md) · [schema review](docs/database/schema-review.md) · [backup & restore](docs/database/backup-restore.md) · [evidence architecture](docs/media/evidence-architecture.md) · [GPS and time](docs/location/gps-and-time.md)
- Security: [security review](docs/security/security-review.md) · [privacy review](docs/security/privacy-review.md) · [threat model](docs/security/threat-model.md) · [authentication](docs/security/authentication.md)
- Operations: [container security](docs/devops/container-security.md) · [CI/CD](docs/devops/ci-cd.md) · [deployment readiness](docs/devops/deployment-readiness.md) · [observability](docs/observability/observability-architecture.md)
- [Phase 7 readiness (notifications, design only)](docs/notifications/phase-7-readiness.md)
- [Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md) · [Changelog](CHANGELOG.md)
