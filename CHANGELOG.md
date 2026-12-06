# Changelog

All notable changes to this project are documented here. Format: [Keep a Changelog](https://keepachangelog.com/),
versioning: [SemVer](https://semver.org/).

## [Unreleased]

## [0.6.0] – 2026-12-02 – Pre-Phase-7 architecture hardening (no new product features)

Review and hardening pass before Phase 7. Everything is additive: no existing row, identifier or API field was removed or changed.
Start with [docs/reviews/pre-phase-7-review.md](docs/reviews/pre-phase-7-review.md); executed results in the [test report](docs/reviews/pre-phase-7-test-report.md),
[security report](docs/reviews/pre-phase-7-security-report.md) and [change log](docs/reviews/pre-phase-7-change-log.md) (exact file list).
**There is no Phase 6 in this repository** – this release builds directly on 0.5.0.

### Database (migrations `20261201120000_pre_phase7_hardening`, `20261202090000_evidence_version_fill_once`; rollback scripts in `services/api/prisma/rollbacks/`)
- **Runtime role `tg_api`** (least privilege; no DDL, no superuser, audit/history append-only at privilege level, no hard delete of reports/users/locations) replaces
  the owner/superuser as the API's identity. Explicit grants (`app-role-grants.sql`) are re-applied by the new `db-roles` job after every migration (ADR-0012).
- **Tamper protection:** triggers keep verified evidence fingerprints immutable and block hard deletes (opt-out only for a superuser transaction).
- **UUIDv7** defaults for new rows (`uuid_generate_v7()`) and a monotonic application generator; existing ids untouched.
- **Validated coordinates** (`tg_point()`), because the PostGIS geography cast silently coerces out-of-range input.
- **Time and provenance:** the client's UTC offset is stored beside every instant; location source (`device_gps`/`manual`/`unknown`), device fix time and mock-provider flag; `created_at` exposed.
- Constraints and indexes: unique `(report_id, sha256)`, draft ⇒ not submitted, offset/dimension ranges, three foreign-key indexes and two for the background sweeps; pool size and statement/lock/idle timeouts.
- Both migrations were applied to a restored copy of real data, rolled back, and the schema compared (`npm run migration:rollback-check`).

### API
- **Rate limiting** (own implementation, `@nestjs/throttler` cannot load under ESM NestJS 12): per IP before authentication, per user, stricter budget for expensive writes; `429` + `Retry-After` (ADR-0013).
- Explicit JSON body limit (`413`), `Cache-Control: no-store`, Swagger off in production, W3C `traceparent` / `X-Trace-Id` and `trace_id`/`span_id` in logs, **Prometheus metrics** on an internal port (9464), Keycloak security events.
- **Additive contract changes:** `GET /reports/{id}/evidence` and `GET /reports/{id}/evidence/{evidenceId}` (new); response fields `createdAt`, `incidentUtcOffsetMinutes`,
  `location.source`/`capturedAt`/`mockProvider`, evidence `width`/`height`/`fps`/`capturedUtcOffsetMinutes`; request fields `location.source`/`capturedAt`/`mockProvider` (optional).
  OpenAPI path parameters renamed to `{reportId}` (URLs unchanged). `docs/api/openapi.json` refreshed; the old snapshot did not list the evidence read endpoints.
- Video **resolution and frame rate** are read from the container next to the duration; thumbnail generation has a database-backed sweep for interrupted jobs.
- Version 0.6.0.

### Mobile
- Incident and capture times carry the device's UTC offset (EXIF offset or local zone) instead of a bare UTC string; the incident time is the earliest capture **by instant** (strings with different offsets do not sort lexicographically).
- Location is sent with its provenance (`device_gps`), the device fix time and the Android mock flag (advisory only; never shown as "verified").
- Upload robustness: a **90 s stall watchdog** aborts a transfer that makes no progress, and transient failures (lost connection, 408/429/502/503/504) are retried automatically after 1 s and 4 s – every retried call is idempotent (Idempotency-Key, same bytes to the same presigned URL, idempotent `complete`/`submit`).
- Location capture no longer leaves its 15 s timeout timer running after a fix arrives (found by Jest's "worker failed to exit gracefully" warning; fixed and re-run).

### Infrastructure and tooling
- Compose: memory/PID/CPU limits on every service, `cap_drop: ALL` on API, MinIO and gateway, metrics and rate-limit settings, `db-roles` job; PostgreSQL image built with OS updates.
- **API image is now production-only** (no jest/babel/swc: 268 instead of 412 top-level modules, 865 → 737 MB); Trivy: API 0 unaccepted, gateway 0, PostgreSQL 0 outside the base image's `gosu` (see container-security).
- Scripts: encrypted `backup` (no secrets inside), `restore-verify` (15 checks incl. evidence hash vs database), `verify-migration-rollback`, `db-explain-review`, `audit-gate` (expiring exceptions), `sbom` (CycloneDX), `check-docs`, `gen-api-inventory`; `infra:verify` extended to 70 checks.
- **CI workflow** (lint, typecheck, unit, integration, e2e, build, dependency/secret/container scans, SBOM, docs check) and Dependabot – **defined but never run on a runner**.
- ESLint flat configuration (zero warnings enforced). Dependency: `prom-client` 15.1.3; `effect` forced to 3.22.5 (advisory).

### Tests (executed 2026-12-02, see the test report)
- API unit 134, API integration 311 (statements 88.9 %, lines 92.4 %), mobile 155; `infra:verify` 70/70, `e2e:report` 31/31, restore verification 15/15, Google IdP wiring 8/8.

### Documentation
- ADR-0012, 0013, 0014; architecture (current state, service inventory, communication flows, module design, API inventory); database (schema, index, backup/restore); media (evidence architecture, upload security, processing);
  GPS and time; security (review, privacy review/KVKK, threat model); DevOps (container security, CI/CD, deployment readiness); observability; **Phase 7 notification readiness (design only)**; recovery plan; the four review reports.

### Changed (behaviour that existing deployments will notice)
- **Existing `.env` files must add `POSTGRES_API_USER` / `POSTGRES_API_PASSWORD`** and should add `BACKUP_PASSPHRASE`; run `npm run infra:up` so the `db-roles` job creates the role. Rate limits apply (defaults 600/min per IP, 120/min per user and route, 30/min for writes).
- Backups no longer contain `.env`, keys or `backups/` itself. (The first recovery point of this review, taken before the fix, still contains `.env` inside the encrypted archive.)

### Known limitations carried forward (details in the review)
- No TLS locally; no malware scan; audit trail is append-only but not tamper-evident; no Object Lock/encryption at rest; OpenTelemetry SDK not installed (trace ids only);
  evidence/GPS authenticity cannot be proven by hashing; no privacy notice/consent flow (launch blocker, not a Phase 7 blocker); no real-device test; Google sign-in never exercised end to end;
  `expo` 58.1.0 not adopted (expo-doctor 19/20); `pg` pinned below 9 until Prisma's concurrent in-transaction queries are supported.

## [0.5.0] – 2026-12-01 – Phase 5: Media & evidence upload service

### Added
- **Direct uploads with short-lived signed URLs:** the app asks the API for an upload authorization, receives a controlled upload reference and presigned
  PUT URL(s) (15 min), uploads straight to MinIO and calls `complete`. Files up to 16 MiB use one PUT; larger files use multipart with one URL per part.
  Resume after interruption re-sends only the missing parts, also after an app restart. No storage credentials ever reach the device (ADR-0011).
- **Server-side verification before anything counts as evidence:** size, SHA-256, file content vs. declared type (magic bytes: JPEG, PNG, WebP, HEIC/HEIF, MP4/MOV) and video
  duration read from the container (`mvhd`, no decoding). Verified bytes are copied from a staging bucket into the versioned evidence bucket, pinned to the verified ETag.
- **Storage gateway** (nginx, published on loopback, `STORAGE_PUBLIC_URL`): presigned requests only, PUT → staging keys only, GET → originals/derived only, body cap, no listing/console/admin; re-resolves MinIO's address (survives MinIO restarts) and keeps presigned signatures out of its logs.
- **Separate buckets** `<bucket>-uploads` (staging, 1-day lifecycle) and `<bucket>-derived` (thumbnails), plus a **presign-only MinIO user** (`MINIO_PRESIGN_*`).
- **Evidence metadata:** original filename, storage version id, server-measured duration, processing status; tables `evidence_uploads` (every attempt) and `evidence_derivatives`.
  Migration `20261130120000_media_upload_service`.
- **Thumbnails:** 480 px JPEG without EXIF/GPS in the derived bucket (photos; none for video/HEIC yet). Originals are never modified.
- **Secure downloads:** `GET …/download-url` and `…/thumbnail-url` – presigned, version-pinned, 5 min, `attachment` with a server-chosen name, audited; reporter or reviewers of submitted reports only.
- **Evidence management:** `POST/DELETE /reports/{id}/evidence` on drafts; abort/resume endpoints for uploads. The Phase 4 `PUT …/content` remains as a fallback (now through staging + the same verification).
- **Mobile:** direct/multipart upload engine, persisted upload references, evidence reconciliation with the server draft, "Kabul edilmedi" marker and replacement of refused files.
- `infra:verify` 52 checks (gateway, presign user limits, staging/derived buckets, lifecycle); `e2e:report` rewritten for the direct-upload flow.
- Tests: API 71 unit + 181 integration (new: media upload, signed URL expiry); mobile 135; see the Phase 5 test report.
- Docs: ADR-0011, Phase 5 test report; updates to API, database, security, architecture, testing and mobile docs.

### Changed
- Upload bytes no longer pass through the API by default. Evidence status changes only after `complete` verifies the staged bytes.
- API returns `uploadsPath`, `originalFilename`, `durationSeconds`, `processingStatus`, `thumbnailAvailable` on evidence. Version 0.5.0.
- Creating a report with the same file listed twice is rejected (400); adding the same file again returns `DUPLICATE_EVIDENCE` (409).
- The mobile editor keeps evidence editable after a failed or interrupted submission (until the report is submitted) so a refused file can be replaced; description and location stay locked.
- New required API settings: `STORAGE_PUBLIC_ENDPOINT`, `STORAGE_PRESIGN_ACCESS_KEY`, `STORAGE_PRESIGN_SECRET_KEY`. **Existing `.env` files must add `MINIO_PRESIGN_USER` / `MINIO_PRESIGN_PASSWORD`.**
- Dependency: `sharp` 0.35.5 (thumbnails). Container image `nginx-unprivileged` 1.30.4 for the gateway.

### Not yet implemented / limitations
- Not tested on a real device or simulator; direct upload from a phone needs `STORAGE_PUBLIC_URL` set to an address the phone can reach.
- Largest files exercised: 33 MiB (integration) and 17 MiB (end to end); the 500 MB limit itself was not exercised with a real file of that size.
- HEIC and MOV were tested with synthetic containers (type detection), not files from real iPhones.
- Plain HTTP in local development (TLS needed at the gateway for any shared deployment). No malware scan or full media decoding; no thumbnails for video/HEIC.
- Stale multipart uploads rely on MinIO's own cleanup (documented default 24 h, not verified here); upload history rows have no retention job yet.

## [0.4.0] – 2026-11-30 – Phase 4: Traffic violation reporting

### Added
- **Citizen reporting flow (mobile):** choose a category, take photos or videos with the camera or pick them
  from the gallery (multiple), add an optional description (≤ 2000 characters), automatic GPS location,
  incident time from EXIF or capture time, review, confirm, upload with progress, and a tracking number.
  Denied camera, microphone, photo or location permissions show explanations and a Settings link. The flow
  stays usable through the gallery.
- **Local drafts:** stored in the app's document directory (JSON plus byte-identical media copies with
  SHA-256). They survive restarts, are scoped to the logged-in user, and appear under "Taslaklar" in My
  Reports. They can be saved, restored and cancelled. Duplicate files are ignored.
- **Resumable, duplicate-safe submission engine:** single-flight per draft. Progress is persisted after every
  step, already uploaded files are skipped, and errors are mapped to Turkish messages (network, session,
  validation, integrity, missing file). A synchronous double-tap guard is added.
- **API:** `GET /api/v1/categories` (public); draft creation with a required `Idempotency-Key` header (replay
  returns 200, a key reused with a different payload returns 409); `PUT …/evidence/{id}/content` (raw-byte
  streaming to MinIO with SHA-256 and size verification; mismatch returns 422 and the object is discarded and
  audited; 411/413/415 checks); `POST …/submit` (idempotent, 422 `EVIDENCE_INCOMPLETE`); `DELETE` for
  drafts; storage readiness in `/health`.
- **Data-driven categories:** table `violation_categories` (10 seeded, only `illegal_parking` "Yanlış Park"
  enabled) with per-category evidence limits, media kinds and maximum video length.
- **MinIO:** versioned evidence buckets, a least-privilege API user `tg-api` with its own policy, and an
  idempotent `minio-init` script.
- `npm run e2e:report`: the full flow against the running containers (Keycloak PKCE, API, MinIO byte
  comparison, reviewer decision, cancellation).
- Tests: API 45 unit + 139 integration; mobile 119 (48 new reporting tests); `infra:verify` 33 checks;
  `e2e:report` 15 checks.
- Docs: ADR-0010, Phase 4 test report; updates to the API, database, security, architecture and mobile docs.

### Changed
- Statuses are now `draft, submitted, processing, under_review, approved_for_review, rejected, closed`.
  `ai_pre_screened` was renamed to `processing` and `forwarded_to_authority` to `approved_for_review`; existing
  rows are migrated in place. New reports start as `draft`; only `/submit` moves them to `submitted`.
- `reports.category` is now a foreign key to `violation_categories` (it was an enum); added `client_request_id`
  and `submitted_at`; evidence gets `server_sha256` and `uploaded_at`. Migration
  `20261130000000_reporting_workflow` is hand-written and data-preserving, with a test.
- Content edits are allowed only in `draft`. Reviewers never see drafts. User-facing texts state that a
  received report is not accepted by EGM.
- Root `overrides` pin `react-dom` 19.3.0 (it matches `react`, so Expo typed routes resolve one copy).
- New `.env` variables `MINIO_API_USER` / `MINIO_API_PASSWORD` (the API's MinIO user). **Existing `.env`
  files must add them** (see `.env.example`).
- Mobile `doctor` script now runs a pinned `npx -y expo-doctor@1.21.9` (it failed after `npm ci` because
  expo-doctor is not a dependency).

### Not yet implemented / limitations
- Not tested on a real device or simulator (native camera, picker and upload are covered by mocks and by
  native-source review).
- expo-doctor 19/20: `expo` 58.1.0 was released on 2026-11-26. It was deliberately not adopted yet; the
  locked 58.0.26 passes all checks.
- iOS picker re-encodes PNG images. Upload resume works per file, not per byte. No reverse geocoding
  (privacy). `processing` stays unused until the analysis pipeline exists. No rate limiting, malware scan
  or content sniffing yet.

## [0.3.0] – 2026-11-23 – Phase 3: Authentication & Google login

### Added
- **Keycloak 26.8** in Docker Compose: own `keycloak` database + non-superuser role (`keycloak-db-init`), realm
  `trafik-gozu` imported from JSON (secrets via env placeholders), idempotent `keycloak-config` job (default role
  CITIZEN, test-user passwords, optional Google provider; retries while Keycloak's DB pool recovers).
- Realm: roles CITIZEN/REVIEWER/ADMIN (CITIZEN default), public client `trafik-gozu-mobile` (Authorization Code +
  PKCE S256 required, no secret, no password grant), dev-only `trafik-gozu-dev-cli`, audience `trafik-gozu-api`,
  5-min access tokens, refresh-token rotation, brute-force protection, registration, Turkish locale, 3 test users.
- **Google login** via Keycloak identity brokering, configured only from `.env` (`GOOGLE_CLIENT_ID/SECRET`);
  Google Cloud Console guide; `npm run auth:verify-google` wiring check (temporary fake client, removed afterwards).
- **API:** global default-deny `AuthGuard` with `jose` (JWKS, alg allow-list, iss, aud, exp/nbf, typ, sub),
  `@Public`/`@Roles`, `GET /api/v1/me`, just-in-time user provisioning by `sub`, legacy-row linking only with a
  verified e-mail (audited), error codes `TOKEN_INVALID`/`TOKEN_EXPIRED`; migration `20261115100000_auth_identity`.
- **Mobile:** Keycloak login screen (e-mail/password, Google, register), session restoration, proactive refresh with
  de-duplication, logout (back-channel + local wipe), Turkish error messages, refresh token in OS keystore only;
  My Reports now loads from the API.
- `@trafik-gozu/api-client`: async token provider, `me()`, one refresh+retry on `TOKEN_EXPIRED`.
- Tests: API 40 unit + 105 integration (13 against real Keycloak incl. browserless PKCE login); mobile 73;
  `infra:verify` 24 checks; Google wiring 8 checks.
- Docs: ADR-0009, `docs/security/authentication.md`, Phase 3 test report.

### Changed
- `users`: `external_subject`, `identity_provider`, `email_verified`, `last_login_at`; `role` is now an informational
  snapshot (authorization uses token roles).
- Report authorization uses token roles; `POST /reports` requires CITIZEN.

### Removed
- `X-User-Id` dev header, `AUTH_DEV_HEADER_ENABLED` (startup fails if still set), demo-user seed (`api:seed`). ADR-0008 superseded.

### Not yet implemented
- Real Google sign-in not tested (no credentials); on-device/simulator login not tested; MFA, rate limiting,
  e-Devlet/phone verification, branded login theme, production Keycloak (TLS, SMTP).

## [0.2.0] – 2026-11-15 – Phase 2: Backend & REST API

### Added
- **`services/api`** – NestJS 12 modular monolith (Node 22, TypeScript ESM): modules `health`, `users`, `reports`,
  `evidence`, `locations`, `notifications`, `audit`, `common` (+ `prisma`). ADR-0007.
- Endpoints: `GET /api/v1/health` (+ `/health/live`), `GET/POST /api/v1/reports`, `GET/PATCH /api/v1/reports/{id}`.
- Request/response DTOs with class-validator rules; consistent `{ data, meta }` / `{ error, meta }` envelope and
  stable error codes; centralised exception filter; pino structured JSON logs with redaction; `X-Correlation-Id`
  propagation (logs, responses, audit rows); offset pagination with filters/sorting; URI versioning; Swagger UI
  and OpenAPI JSON/YAML (`/api/docs`).
- Report status-transition policy (human review only, AI status system-only, reason required for rejection),
  optimistic locking (`version`), status history, transactional audit trail; notifications seam (log only).
- Prisma 7 schema + initial migration: `users`, `reports`, `locations` (PostGIS `geography(Point,4326)` + GiST),
  `evidence` (metadata only, no binaries), `report_status_history`, `audit_logs` (append-only via triggers);
  UUID keys, CHECK constraints, tracking-code sequence.
- Temporary `X-User-Id` dev identity (`AUTH_DEV_HEADER_ENABLED`, refused in production) – ADR-0008; dev seed with
  two demo users (`npm run api:seed`).
- Docker: multi-stage non-root API image; Compose `api-migrate` job (`prisma migrate deploy`) and `api` service
  (read-only FS, health check on `/api/v1/health`, internal network); API port in the loopback override.
- Tests: 23 API unit tests, 65 API integration tests (Supertest + real PostGIS test DB); `infra:verify` extended to 16 checks.
- `scripts/test-api-integration.sh`, `scripts/api-seed-dev.sh`; docs: ADR-0007/0008, API, database, Phase 2 test report,
  OpenAPI snapshot.

### Changed
- `@trafik-gozu/api-client` now targets the real API (`/api/v1/reports`, `/api/v1/health`), unwraps the envelope and
  exposes error codes. Removed the provisional `getMyReports`/`getMe` (no matching endpoints).
- `.env.example`: API variables; note that `POSTGRES_PASSWORD` must be URL-safe.

### Not yet implemented
- Authentication/registration, media upload to MinIO, AI pipeline, notification delivery, rate limiting,
  mobile ↔ API integration, admin web. See `docs/testing/phase-2-test-report.md`.

## [0.1.0] – 2026-11-14 – Phase 1: Repository & mobile foundation

### Added
- npm-workspaces monorepo with `apps/`, `services/`, `packages/`, `infrastructure/`, `docs/` skeleton.
- **Mobile app** (`apps/mobile`, Expo SDK 58, React Native 0.88, TypeScript strict, Expo Router):
  - Splash, Home, Login (placeholder), Report Categories, My Reports, Profile, Settings screens.
  - Home: logo placeholder, welcome message, primary "İhlal Bildir" button, My Reports section,
    information section, bottom tab navigation.
  - Navy / white / red-accent / neutral-gray design tokens and shared UI components.
  - TanStack Query, Zustand stores (auth placeholder, settings), React Hook Form + Zod on the login form.
- Shared packages: `@trafik-gozu/shared-types`, `@trafik-gozu/validation`, `@trafik-gozu/api-client` (skeleton).
- Jest + React Native Testing Library test suite (39 tests), including real-route navigation tests.
- Docker Compose: PostgreSQL 17 + PostGIS 3 (multi-arch custom image), MinIO (Chainguard image),
  one-shot private bucket init; health checks, named volumes, internal-only network, no published ports;
  optional loopback-only port override.
- Dependency-free secret scanner (`npm run check:secrets`).
- Docs: README, CONTRIBUTING, SECURITY, architecture overview, ADR-0001…0006, api/database/security/testing
  docs, Phase 1 test report.

### Not yet implemented
- Real authentication, report submission, media capture, GPS, backend API, AI service, admin web.
  See `docs/testing/phase-1-test-report.md`.
