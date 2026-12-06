# Pre-Phase-7 test report — executed results

Date: 2026-12-02 · Everything below was **executed** in the final verification run (clean `npm ci`, rebuilt images, stack recreated). Raw logs of the run are in `artifacts/final-*.log|json` (local, git-ignored); the numbers are copied here.
Rule applied: nothing that was not run is marked PASS — those items are listed in §7 as **NOT VERIFIED**.
Companions: [review](pre-phase-7-review.md) · [security report](pre-phase-7-security-report.md) · [change log](pre-phase-7-change-log.md).

## 1. Environment

| Item | Value |
|---|---|
| Host | macOS (Darwin 25.6, Apple Silicon `arm64`), no GPU, no physical phone, no Xcode / Android SDK |
| Runtime | Node 22.23.4, npm 10.9.9, Podman 6.1.2 (rootless) with Docker Compose 5.7.0 as provider |
| Stack | PostgreSQL 17.12 + PostGIS 3.7.0, MinIO RELEASE.2026-11-12 (Chainguard), Keycloak 26.8.2 (rebuilt tag pulled 2026-12-02), nginx-unprivileged 1.31.7 gateway, API 0.6.0 |
| Data | the development database with real test data (9 evidence files, 18 locations, 4 Keycloak users) plus data created by the tests |

## 2. Summary

| # | Check (command) | Result | Time |
|---|---|---|---|
| 1 | `npm ci` | **PASS** — 1 553 packages | 42 s |
| 2 | `npm run lint` (ESLint, `--max-warnings=0`) | **PASS** — 0 errors, 0 warnings (first run found 1 error, fixed — §6) | 4–16 s |
| 3 | `npm run typecheck` (5 workspaces) | **PASS** | 16 s |
| 4 | `npm test` — API unit | **PASS** — 11 suites, **134** tests | 2.5 s |
| 5 | `npm test` — mobile | **PASS** — 10 suites, **155** tests (no open-handle warning after the fix) | 10–16 s |
| 6 | `expo export` (Android + iOS) | **PASS** — two Hermes bundles of 4.3 MB | 16 s |
| 7 | `expo-doctor` (pinned 1.21.9) | **19/20** — the single failure is `expo` 58.1.0 being available (deliberately not adopted; same as Phases 4–5) → **WARNING** | < 1 min |
| 8 | `npm run test:api:integration -- --coverage` | **PASS** — 15 suites, **311** tests; statements 88.85 %, branches 78.47 %, functions 88.85 %, lines 92.42 % | 36–50 s |
| 9 | `npm run infra:verify` | **PASS** — **70** checks passed, 0 failed | 2–3 min |
| 10 | `npm run e2e:report` | **PASS** — **31** checks | 1–2 s |
| 11 | `npm run auth:verify-google` | **PASS** — 8 checks (wiring with a temporary fake client; no real sign-in) | < 1 min |
| 12 | `npm run backup:verify` | **PASS** — backup 57 MB / 20 files, restore into an isolated container, **15** checks | 14 s |
| 13 | `npm run migration:rollback-check -- 20261202090000_evidence_version_fill_once` | **PASS** — schema identical after rollback, row counts and ids unchanged | 10 s |
| 14 | `npm run check:secrets` | **PASS** — 308 files, 0 findings | seconds |
| 15 | `npm run audit:gate` | **PASS** — 0 critical, 3 high (all with a reasoned exception expiring 2027-03-01), 21 moderate; no unaccepted high/critical | 5 s |
| 16 | `npm run sbom` | **PASS** — CycloneDX 1.5, 1 664 components; copyleft notice: LGPL libvips (via `sharp`) | seconds |
| 17 | Trivy image scans (fixable HIGH/CRITICAL) | API **0** unaccepted (1 accepted, expiring) · gateway **0** · PostgreSQL **0** (outside `gosu`) · MinIO **0** · Keycloak **4** upstream (§5) | – |
| 18 | `npm run docs:check` | see §5.4 (recorded after the last document change) | < 1 s |

Total automated tests executed: **600** (134 + 311 + 155) plus **70 + 31 + 8 + 15** scripted checks.

## 3. Unit and component tests

### API unit (Jest, `--selectProjects unit`)

| Suite | Tests |
|---|---|
| `architecture.spec.ts` (allowed module-dependency matrix) | 14 |
| `config/env.spec.ts` | 11 |
| `auth/token-verifier.service.spec.ts` | 15 |
| `common/common.spec.ts` | 7 |
| `common/http/trace-context.spec.ts` | 15 |
| `common/rate-limit/rate-limit.spec.ts` | 6 |
| `common/time.spec.ts` | 10 |
| `common/uuid.spec.ts` (RFC 9562 layout, monotonic across a millisecond) | 7 |
| `evidence/media-inspection.spec.ts` (type detection, `mvhd`, video track dimensions/FPS) | 33 |
| `reports/report-status.policy.spec.ts` | 10 |
| `reports/report.constants.spec.ts` | 6 |
| **Total** | **134** |

### Mobile (Jest + React Native Testing Library)

| Suite | Tests |
|---|---|
| `auth-session.test.ts` | 15 |
| `navigation.test.tsx` | 13 |
| `packages.test.ts` | 13 |
| `platform-layout.test.tsx` | 6 |
| `report-drafts.test.ts` | 18 |
| `report-flow.test.tsx` | 22 |
| `report-submission.test.ts` (retry, stall, payload, resume) | 31 |
| `report-time.test.ts` (offsets, instant ordering) | 13 |
| `screens.test.tsx` | 16 |
| `stores.test.ts` | 8 |
| **Total** | **155** |

## 4. Integration tests (real PostGIS as the runtime role, real Keycloak, real MinIO, real gateway)

| Suite | Tests | Covers |
|---|---|---|
| `api.int-spec.ts` | 65 | endpoints, validation, pagination, headers |
| `auth.int-spec.ts` | 28 | JWT validation (`alg=none`, HS256 confusion, wrong issuer/audience/key, tampered roles, token types) |
| `auth-keycloak.int-spec.ts` | 12 | real PKCE login (mandatory, bound to the verifier), redirect-URI and password-grant refusal, refresh rotation, logout, role separation |
| `database.int-spec.ts` | 9 | migrations on legacy data, drift check, no `bytea` |
| `database-hardening.int-spec.ts` | 20 | runtime role privileges, append-only audit, immutable evidence, `tg_point`, UUIDv7, constraints |
| `docs-consistency.int-spec.ts` | 2 | OpenAPI snapshot equals the generated document; inventory fresh |
| `evidence-metadata.int-spec.ts` | 9 | measured duration/resolution/FPS, dimensions |
| `location-time.int-spec.ts` | 35 | UTC + offset, provenance, device vs server times, coordinate bounds |
| `media-upload.int-spec.ts` | 39 | single/multipart upload, resume, tampering, gateway rules, downloads |
| `observability.int-spec.ts` | 8 | metrics exposition (no ids/PII in labels), trace headers |
| `rate-limit.int-spec.ts` | 9 | IP/user/write budgets, `Retry-After`, exemptions |
| `reporting.int-spec.ts` | 24 | create/idempotency/submit/review/cancel |
| `security.int-spec.ts` | 47 | IDOR over all object operations, mass assignment, role boundaries, injection corpus, headers, error bodies |
| `signed-url-expiry.int-spec.ts` | 3 | expired upload, part and download URLs → 403 (2-second TTL) |
| `swagger-disabled.int-spec.ts` | 1 | no Swagger in production mode |
| **Total** | **311** | |

**Coverage** (`--coverage`, integration project only): statements 88.85 %, branches 78.47 %, functions 88.85 %, lines 92.42 %. Weakest files: `all-exceptions.filter.ts` (≈ 65 % — the database-error mapping branches), `uuid.ts` (≈ 77 %), `health.controller.ts` (75 %), `env.ts` (≈ 80 %). Coverage is a pointer, not a quality claim; the security and hardening suites assert behaviour, not lines.

**New in this review:** 130 integration, 63 API unit and 20 mobile tests (previous totals, Phase 5 report: API 71 unit + 181 integration, mobile 135).

## 5. Scripted verification

### 5.1 `infra:verify` — 70 checks

PostgreSQL/PostGIS 3 · MinIO 16 · API (internal network) 10 · **Database roles and tamper protection 9** (runtime role is not a superuser, cannot do DDL, audit append-only, evidence fingerprint immutable, UUIDv7 default, migration state) · **Resource limits, capabilities and observability 6** (memory/PID/CPU limits applied, capabilities dropped, metrics port not published, Keycloak events on) · Storage gateway 12 (presigned-only, method/path rules, header-signed requests refused, body cap, non-root read-only, **follows MinIO after it is recreated with a new IP**, **no signatures in logs**) · Keycloak 7 · Network isolation 4 (no host ports, internal network, no outbound internet from containers incl. the API) · Persistence across `down`/`up` 2 (containers recreated, data survived) · stack start 1.

### 5.2 `e2e:report` — 31 checks (running containers)

PKCE login for citizen and reviewer → category catalogue → idempotent create (replay returns the same report) → direct single PUT and **multipart** upload (2 × 16 MiB parts, server-measured video duration) → API-proxied fallback upload → submit twice (one transition) → **stored objects byte-identical to the originals** (3 files, EXIF preserved) → thumbnail 480×360 without EXIF/GPS in the derived bucket → reviewer download via short-lived URL; unsigned, wrong-method and listing requests refused; anonymous request 401 → reviewer transitions, citizen cannot change status (403) → cancellation discards staged bytes.

### 5.3 Backup, restore, rollback

* `backup:verify`: archive checksum, decryption, all files match `SHA256SUMS`; restore into a throw-away container **with no network and no volume**; both databases restored without errors; applied migrations equal the manifest (6, last `20261202090000_evidence_version_fill_once`); row counts of all 9 tables equal; all constraints validated; audit triggers restored; PostGIS 3.7.0 and the GiST index restored; spatial query works on all 18 locations; Keycloak database restored (4 users); **9 uploaded evidence rows: 0 objects missing, 0 hash mismatches, 0 orphans** — 15/15.
* Earlier in the review (recovery plan): wrong passphrase and a flipped byte were both detected; the first migration was applied to a restored copy of real data, rolled back and the schema dump compared — identical.
* `migration:rollback-check` for the second migration: backup restored, migration rolled back to get the "before" state, re-applied (no row or id changed, schema differs), rolled back (schema **identical** to "before", row counts identical, migration record removed).

### 5.4 Scans and documentation checks

| Scan | Result |
|---|---|
| `npm audit` gate | 0 critical, 3 high accepted with expiry (`minio`, `query-string`, `decode-uri-component`: parse responses of our own MinIO), 21 moderate (dev tooling and transitive) |
| Trivy, API image (fixable HIGH/CRITICAL, with `.trivyignore.yaml`) | exit 0 — 0 unaccepted; without the ignore file: 1 high (`decode-uri-component`); all severities incl. unfixable: 1 critical + 33 high (Debian packages marked "will not fix", not executed by the Node process) |
| Trivy, gateway / PostgreSQL / MinIO | 0 / 0 (skipping the base image's `gosu` binary: 26 findings, very low reachability) / 0 |
| Trivy, Keycloak 26.8.2 | **9 on the previously pulled build → 4 after pulling the rebuilt tag**: RHEL `sqlite-libs` ×3, `guava` (upstream) |
| `check:secrets` | 308 files, 0 findings |
| `docs:check` | **PASS** after the last change (required documents, links and anchors, ADR index, API inventory freshness) — the check failed repeatedly while documents were missing; it found 2 real broken references and one defect of the checker itself (§6) |

## 6. Problems found during the final verification (and what was done)

| # | Observation | Cause | Action | Re-verified |
|---|---|---|---|---|
| 1 | `npm run lint` → 1 error | `prefer-const` in `scripts/check-docs.mjs` | fixed | lint 0/0 |
| 2 | Mobile Jest: "A worker process has failed to exit gracefully" (reproducible) | a **real defect**: `captureLocation` left its 15 s `setTimeout` pending after a fix arrived | timer cleared in `finally`; `--detectOpenHandles` had found nothing (runs in-band) | 3 consecutive runs without the warning; 155/155 |
| 3 | `docs:check` failures | checker slugged heading *markup* instead of rendered text; one stale README anchor; one wrong relative link | checker, README and link fixed | `docs:check` pass |
| 4 | Trivy gate on the API image would fail on an *accepted* finding | exception path `node_modules/…` vs `app/node_modules/…` in the image | path corrected | exit 0 with the ignore file, finding reported without it |
| 5 | **API image contained the whole test toolchain** (jest, babel, swc: 412 top-level modules, 717 MB) | `npm prune --omit=dev` and `npm ci --omit=dev` keep packages the monorepo lockfile marks `devOptional` | new `prod-deps` stage (lockfile re-resolved for the API workspace, 0 version differences across 1 007 packages) | image 865 → 737 MB, 268 modules; `infra:verify` 70/70, `e2e:report` 31/31, thumbnails (sharp) work |
| 6 | First rebuild with the new Dockerfile: `api-migrate` exited 1 (`schema-engine` download blocked: no internet) | engines are fetched by a postinstall script, skipped by `--ignore-scripts`; previously they were downloaded as a side effect of `prisma generate` | explicit postinstall step in the build stage, listing the binary | stack came up, migration job "No pending migrations" |
| 7 | Keycloak: 9 fixable HIGH/CRITICAL | the running image was a stale build of the moving tag `26.8.2` | pulled again, stack recreated; `infra:rebuild` now pulls Keycloak and MinIO | `infra:verify` 70/70, integration 311/311, Google wiring 8/8, e2e 31/31 |
| 8 | Deprecation warning in the API log and in integration runs: *"Calling client.query() when the client is already executing a query … removed in pg@9.0"* | Prisma's query interpreter issues concurrent queries on a transaction connection (seen in the submit transaction); no code of ours does this (no `Promise.all` on a transaction) | **not fixable here** → `pg` stays `^8`, Dependabot ignores pg majors, documented | **WARNING** |
| 9 | First attempt to write the Jest JSON report returned exit 1 | relative `--outputFile` resolved against `services/api` | rerun with an absolute path: 311/311 | – |
| 10 | The ESLint run also scanned a decrypted copy of the baseline sources stored under `artifacts/` | local scratch data inside the repository | `**/artifacts/**` added to the ESLint ignores; the decrypted copy (it contained a `.env`) was deleted | lint 0/0, `check:secrets` clean |

Earlier in the review (kept for completeness): a first run with a throttler library failed 62 tests (library cannot load under ESM NestJS 12 → replaced by an own implementation with tests); an out-of-range-coordinate test proved the geography cast coerces input (→ `tg_point()`); an immutable-evidence test showed any role could set the opt-out setting (→ superuser required); a restore test exposed a missing role (→ globals restored first).

## 7. Not executed — **NOT VERIFIED**

| Item | Why |
|---|---|
| The **CI workflow** (`.github/workflows/ci.yml`) on a runner | no runner in this environment; every command in it was run locally |
| Behaviour on a **real phone or simulator** (camera, picker, native upload, permission dialogs, GPS hardware) | no device, Xcode or Android SDK; covered by mocks and source review only |
| A **real Google sign-in** | no Google credentials; only wiring against a temporary client was tested |
| **Load, throughput and latency**; plans above 200 000 reports; restore time at scale; 500 MB / 10 000-part uploads | not run; database plans were measured at 200 000 reports / 400 000 evidence / 600 000 audit rows |
| **WORM / Object Lock deletion refusal**, SSE | Object Lock cannot be enabled on the existing bucket and SSE needs a KMS (both verified); the deletion experiment's cleanup was blocked by the sandbox and not retried by another route |
| **TLS**, malware scanning, penetration test, fuzzing | not implemented / not performed |
| Kubernetes, Istio/Kiali, PgBouncer, graceful draining under load | design checks only |
| AI service (called "Phase 6" in the task of that day; current Faz 6 = GPS/zaman, [phase-6-gps-time](../phases/phase-6-gps-time.md)) | does not exist in the repository |

## 8. Reproduce

```bash
npm ci && npm run lint && npm run typecheck && npm test
DEV_PORTS=1 scripts/compose.sh up -d --build --remove-orphans
npm run infra:verify                       # recreates the stack isolated (no host ports)
DEV_PORTS=1 scripts/compose.sh up -d       # host ports for the next commands
npm run test:api:integration -- --coverage
npm run e2e:report && npm run auth:verify-google
npm run backup:verify && npm run migration:rollback-check -- 20261202090000_evidence_version_fill_once
npm run check:secrets && npm run audit:gate && npm run docs:check && npm run sbom
scripts/compose.sh up -d --remove-orphans  # back to the isolated mode
```
