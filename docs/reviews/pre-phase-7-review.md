# Pre-Phase-7 architecture hardening review — report

Date: 2026-12-02 · Scope: the whole repository (API, mobile app, database, storage, identity, infrastructure, CI, documentation). **Not a new development phase:** no product feature was added.
Companions: [test report](pre-phase-7-test-report.md) (executed results) · [security report](pre-phase-7-security-report.md) · [change log](pre-phase-7-change-log.md) (every file, migration, contract change) · [recovery plan](pre-phase-7-recovery-plan.md).

Classes used everywhere: **PASS** (verified by a test, scan or measurement run in this review) · **WARNING** (works; improvement or decision recommended) · **FAIL** (broken, insecure or incomplete) · **NOT VERIFIED** (no evidence was obtained). Nothing unexecuted is marked PASS.

## 1. Verdict

| Question | Answer |
|---|---|
| Were critical security, data-integrity or reporting-workflow failures found? | **Yes — all were fixed and re-verified** (security findings S1–S17, four database-related FAILs, details in §5). No such failure is open. |
| Is anything still **FAIL**? | **One:** P1 — no privacy notice / consent flow and no legal basis (KVKK Art. 10). It is a product/legal deliverable, **blocks any pilot with real citizens**, but is not a defect of the reporting workflow, data integrity or security controls. |
| Is the repository ready for Phase 7 (notifications)? | **Technically yes**, provided decisions 1–3 of [phase-7-readiness §6](../notifications/phase-7-readiness.md) are made first (push via FCM/APNs acceptable at all; credentials; content policy). See §8. |
| Has Phase 7 been started? | **No.** It starts only on explicit approval. |

**Premise mismatch the user should know about:** the task says *"Phases 1–6 have already been implemented"*. **The repository contains Phases 1–5.** There is no Phase 6 (no FastAPI/AI service code, no Phase-6 documentation or test report; `services/ai-service`, `services/media-service` and `apps/admin-web` contain only a README) and no git history (no commit exists). The review assessed what is present; every requirement that assumed the AI service is classified as a design constraint, not a verified property. *(Numaralandırma notu, TG-0028: burada "Phase 6" o günkü görev metnindeki AI servisi fazıdır. Güncel planda Faz 6 = GPS, tarih ve zaman, bkz. [phase-6-gps-time](../phases/phase-6-gps-time.md). AI ilk dilimi TG-0027.)*

## 2. Method

1. **Inspect before changing:** read README, ADR-0001–0011, architecture/API/database/security/testing documents, then the code and configuration; verified claims by running things (scans, `EXPLAIN` on 200 000 reports, restore tests) instead of trusting the documents.
2. **Recovery plan first:** encrypted recovery points (database, Keycloak, evidence, source) and a rehearsed restore **before** the first change ([recovery plan](pre-phase-7-recovery-plan.md)).
3. **Change only with justification, additively:** no destructive migration, no existing row or id changed, no existing API field removed, working modules kept (NestJS modular monolith, MinIO, Keycloak; no microservice introduced).
4. **Verify after:** a complete clean run of every check at the end ([test report](pre-phase-7-test-report.md)); problems found by that run were fixed and the affected checks repeated.
5. **Document decisions:** ADR-0012 (database), 0013 (API and observability), 0014 (media processing and storage integrity).

## 3. Architecture (as built, after the review)

```mermaid
flowchart TB
  citizen([Citizen]) --> app
  reviewer([Reviewer / Admin<br/>console NOT built]) -.-> api
  subgraph phone["Citizen's phone (untrusted)"]
    app["Expo / React Native app<br/>local drafts · camera · GPS · SHA-256"]
  end
  subgraph edge["Edge — loopback locally, TLS ingress in production"]
    kc["Keycloak 26.8.2<br/>OIDC · PKCE · events"]
    gw["Storage gateway (nginx)<br/>presigned requests only"]
    api["API — NestJS modular monolith<br/>rate limits · validation · audit"]
  end
  subgraph internal["tg_internal — no internet, no host ports"]
    pg[("PostgreSQL 17 + PostGIS<br/>owner role ≠ runtime role tg_api")]
    minio[("MinIO<br/>originals (versioned) · staging · derived")]
    met["/metrics :9464"]
  end
  google[("Google Identity<br/>optional, wiring tested only")]
  ai[["AI service — NOT IMPLEMENTED<br/>(advisory only, on-prem, ADR-0003/0005)"]]
  app -- "OIDC code + PKCE" --> kc
  kc -. brokering .-> google
  app -- "REST /api/v1 + JWT" --> api
  app -- "presigned PUT/GET (no token)" --> gw --> minio
  api -- JWKS --> kc
  api -- "SQL as tg_api" --> pg
  api -- "S3 (api user) · presign (offline)" --> minio
  kc --> pg
  api --- met
  api -. "future" .-> ai
```

## 4. Service communication

| From → To | Protocol / identity | Network |
|---|---|---|
| App → Keycloak | OIDC Authorization Code + PKCE S256 (public client, no secret) | edge |
| App → API | REST/JSON, `Authorization: Bearer` (5-minute access token), rate limited per IP and per user | edge |
| App → Storage gateway | HTTP PUT/GET with a **signed URL only** (one object, one method, 15 / 5 min) | edge |
| Gateway → MinIO | S3, signature taken from the URL; MinIO re-resolved every 10 s | internal |
| API → Keycloak | JWKS fetch (public keys only) | internal |
| API → PostgreSQL | SQL as the least-privilege role `tg_api` (pool ≤ 10, statement timeout 30 s) | internal |
| API → MinIO | S3 as the API user (no delete-version, no root); URL signing with a separate presign-only user | internal |
| Keycloak → PostgreSQL / Google | JDBC (own database and role) / HTTPS (only if Google login is configured) | internal / egress |
| Prometheus → API | `/metrics` on port 9464, internal only (no scraper exists yet) | internal |
| API → AI / notification worker | not built | – |

Sequence diagrams (login, create/upload/complete/submit, review and download, failure handling) and the asynchronous-work table: [communication-flow](../architecture/communication-flow.md). Service-by-service table: [service-inventory](../architecture/service-inventory.md).

## 5. Findings register (initial → final)

"Initial" is the state at the start of the review. Rows marked ◆ were found **by the final clean verification** rather than by the first inspection. Detail and evidence are in the linked documents.

### 5.1 Database ([schema-review](../database/schema-review.md), [index-review](../database/index-review.md), [backup-restore](../database/backup-restore.md), [ADR-0012](../adr/0012-database-hardening.md))

| ID | Finding | Initial | Final |
|---|---|---|---|
| D1 | API connected as the PostgreSQL superuser that owns the schema | FAIL | PASS — runtime role `tg_api`, explicit grants, integration tests run as that role |
| D3 | PostGIS `geography` cast silently coerced out-of-range coordinates; the CHECK could not catch it | FAIL | PASS — `tg_point()` validates before the cast |
| D5 | Evidence order non-deterministic for equal `created_at` | FAIL | PASS — `(created_at, id)`, monotonic UUIDv7 |
| S4 | Backups contained `.env` | FAIL | PASS — excluded and verified; the *first* recovery point still holds `.env` inside its encrypted archive |
| D2 | Random UUIDv4 keys | WARNING | PASS — UUIDv7 for new rows, old ids untouched |
| D4 | Client UTC offset lost | WARNING | PASS — offsets stored beside the UTC instants |
| D6 | Three foreign keys without index | WARNING | PASS |
| D7 | Duplicate file per report enforced only in code | WARNING | PASS — unique `(report_id, sha256)` |
| D8 | Verified evidence/history could be altered by any writer | WARNING | PASS — triggers + privileges |
| D9 | 6 legacy evidence rows without storage version id | WARNING | WARNING — filling once is now allowed; not auto-filled (procedure documented) |
| D10 | Locations are not removed with a report | WARNING | WARNING — erasure procedure documented, unexecuted |
| D11 | No retention periods or deletion jobs | WARNING | WARNING — periods proposed, jobs not built |
| D12 | Audit log append-only but not tamper-evident | WARNING | WARNING — hash chain evaluated, not built |
| D13 | Migrations run as the superuser owner | WARNING | WARNING (short-lived job) |
| D14 | Pool size hard-coded; pooler untested | WARNING | PASS (setting) / NOT VERIFIED (PgBouncer) |
| D15–D18 | No external I/O inside transactions; `timestamptz` everywhere; no `bytea`; 0 orphans in live data; additive migrations with rollback | – | PASS |
| D19, I8 | Restore time and query plans above ~200 000 reports / under concurrent load | – | NOT VERIFIED |
| I1–I2, I5–I7 | Offset pagination degrades; status counts scan the table; unused/redundant indexes; planning time of spatial queries | – | WARNING (measured, proposals documented) |
| B-1 | Backup/restore: encrypted, checksum-verified, restored into an isolated container (15 checks incl. every evidence hash), rollback of both migrations verified | – | PASS |
| B-2 | Backup scheduling, key escrow, point-in-time recovery (WAL archiving), restore at scale | – | WARNING / NOT VERIFIED |

### 5.2 Backend and REST API ([backend-module-design](../architecture/backend-module-design.md), [api-inventory](../architecture/api-inventory.md), [error-handling](../api/error-handling.md), [ADR-0013](../adr/0013-api-hardening-and-observability.md))

| ID | Finding | Initial | Final |
|---|---|---|---|
| A1 | No rate limiting; unauthenticated floods reached JWT verification | FAIL | PASS — two-stage limiter (own implementation; `@nestjs/throttler` cannot load under ESM NestJS 12), 9 integration + 6 unit tests |
| A2 | OpenAPI snapshot in the docs was stale (omitted two evidence read endpoints) and path parameters were named inconsistently | WARNING | PASS — snapshot compared with the generated document by a test; `{reportId}` everywhere (URLs unchanged); inventory generated |
| A3 | Implicit body limit, no `Cache-Control`, Swagger on in production | WARNING | PASS |
| A4 | Error handling | – | PASS — one filter, uniform envelope, no internals in bodies (tested) |
| A5 | Module boundaries: type-level cycles | WARNING | PASS — allowed-dependency matrix enforced by `architecture.spec.ts` |
| A6 | `reports` module large (~2 100 lines; three concerns) | – | WARNING — split candidate documented; **no split now** (no benefit without a trigger) |
| A7 | Process-local state (rate-limit counters, caches, thumbnail jobs) | – | WARNING — correct per instance; shared store/ingress limits needed at N > 1 |
| A8 | Offset pagination on deep pages | – | WARNING — keyset with the reviewer UI |
| A9 | Thumbnails generated inside the API process | – | WARNING — durable (DB-backed sweep), extraction triggers documented ([ADR-0014](../adr/0014-media-processing-and-storage-integrity.md)) |
| A10 | Graceful shutdown hooks | – | PASS (hooks); NOT VERIFIED (draining under load) |
| A11 | API throughput and latency under concurrent load | – | NOT VERIFIED — no load test was run |
| A12 | `pg` emits a deprecation warning: Prisma's query interpreter issues concurrent queries on one transaction connection (seen in the submit transaction); pg 9 will remove the implicit queueing ◆ | – | WARNING — works on pg 8; `pg` major updates are blocked in Dependabot until Prisma supports it |
| A13 | No microservice introduced; NestJS stays a modular monolith; Python AI service does not exist | – | PASS / n.a. |

### 5.3 Authentication and authorization ([security-review §4](../security/security-review.md))

| ID | Finding | Final |
|---|---|---|
| U1 | OIDC code flow + PKCE S256, public client, JWKS signature, `alg` allow-list, `iss`/`aud`/`exp`/`typ`/`sub`, 5-minute tokens | PASS (28 unit/integration + 12 against real Keycloak) |
| U2 | Refresh rotation (old token rejected — tested); refresh token only in the OS keystore; logout ends the session; session restoration. Reuse-triggered session revocation and brute-force lockout are **configured but not exercised** | PASS / behaviour NOT VERIFIED |
| U3 | Roles CITIZEN/REVIEWER/ADMIN taken from the current token; DB `role` informational; IDOR across 15 object operations; mass assignment; privilege escalation | PASS (47 security tests) |
| U4 | Access token stays valid ≤ 5 min after logout (no introspection) | WARNING (documented) |
| U5 | SSO idle 30 days / max 90 days; no MFA for reviewer/admin; registration open without e-mail verification | WARNING |
| U6 | Keycloak runs `start-dev`, HTTP, dev realm leftovers (`exp://*`, dev CLI client, test users) | WARNING — production checklist exists; **must not reach production** |
| U7 | Google sign-in | PASS (wiring against a temporary client, 8 checks) / **NOT VERIFIED** (no real sign-in: no credentials) |

### 5.4 Media and evidence ([evidence-architecture](../media/evidence-architecture.md), [upload-security](../media/upload-security.md), [media-processing](../media/media-processing.md))

| ID | Finding | Final |
|---|---|---|
| E1–E2 | Original byte-identical (EXIF intact), server hash of stored bytes enforced by DB | PASS (e2e compares stored bytes with the originals) |
| E3 | **A SHA-256 proves integrity since receipt, not authenticity of an image** — stated in design, docs and API text; nothing in the product presents a hash as proof of origin | PASS (documented) |
| E4 | Video duration, resolution, FPS and photo dimensions measured by the server | PASS |
| E5 | Object Lock needs a new bucket and a retention-vs-erasure decision (cannot be enabled on the existing bucket — verified) | WARNING |
| E6 | WORM deletion refusal could not be completed (the cleanup command of the experiment was blocked by the sandbox and was not retried by another route) | **NOT VERIFIED** |
| E7–E10 | No object-level encryption at rest (needs KMS — verified); download *use* not audited, no replication; legacy rows without version id; iOS re-encodes gallery PNG | WARNING |
| UP1 | **No malware scanning**; reviewers download untrusted originals | WARNING (ClamAV designed, not built) |
| UP2 | Magic-byte detection is shallow; no full decode | WARNING |
| UP3 | Presigned URLs are bearer credentials for their lifetime (≤ 15 / 5 min) | WARNING (accepted) |
| UP4 | Gateway has no per-IP limit | WARNING |
| UP5 | Real devices; 500 MB and 10 000-part limits; very large images/videos | NOT VERIFIED |
| M1–M2 | Processing durable (DB queue + sweep), idempotent; original never modified | PASS |
| M3–M6 | No poison-pill counter; shares the API process; no video/HEIC previews; no ClamAV | WARNING |
| Worker container | Separate media worker evaluated, **deferred with explicit extraction triggers** | decision recorded (ADR-0014) |

### 5.5 GPS, time and evidence authenticity ([gps-and-time](../location/gps-and-time.md))

| ID | Finding | Final |
|---|---|---|
| G1 | Incident time, device capture time, GPS fix time and **server receipt time** are separate, stored in UTC with the client offset preserved | PASS (35 tests) |
| G2 | Coordinates validated in API and database; provenance recorded (`device_gps` / `manual` / `unknown`); **unverified device GPS is never presented as verified** | PASS |
| G3 | PostGIS queries correct and indexed | PASS |
| G4–G7 | Reported location is the position at preparation time, EXIF GPS not compared; mock-location flag advisory and Android-only; no cross-user duplicate-media detection; legacy rows unknown | WARNING (spoofing limits documented honestly) |
| G8 | Real GPS hardware and permission dialogs | NOT VERIFIED |

### 5.6 Mobile ([apps/mobile/README](../../apps/mobile/README.md))

| ID | Finding | Initial | Final |
|---|---|---|---|
| MB1 | Device UTC offset discarded; incident time chosen by string sort (wrong across offsets) | WARNING | PASS (13 + payload tests) |
| MB2 | A stalled upload could hang for ever; no automatic retry of transient failures | WARNING | PASS — 90 s watchdog, retries after 1 s and 4 s, all retried calls idempotent (tests with a stalling fixture) |
| MB3 | ◆ Location capture left its 15 s timeout timer running after a fix (Jest: "worker failed to exit gracefully") | WARNING | PASS — timer cleared; warning gone in repeated runs |
| MB4 | Location sent without provenance or mock flag | WARNING | PASS |
| MB5 | No analytics/crash/tracking SDK (34 dependencies checked); no reverse geocoding | – | PASS |
| MB6 | Bundle builds for Android and iOS (`expo export`); `expo-doctor` 19/20 (`expo` 58.1.0 available, deliberately not adopted) | – | PASS / WARNING |
| MB7 | Settings switches ("notifications", "location consent") are in memory only and sent nowhere | WARNING | WARNING — must become server-side preferences (Phase 7 / privacy) |
| MB8 | Local drafts unencrypted in the app sandbox (OS protection only); app sends no `traceparent` | WARNING | WARNING |
| MB9 | Any behaviour on a real phone or simulator (camera, picker, native upload, permissions) | – | **NOT VERIFIED** — covered by mocks and source review only |

### 5.7 Security and privacy ([security-review](../security/security-review.md), [privacy-review](../security/privacy-review.md), [threat-model](../security/threat-model.md))

| ID | Finding | Initial | Final |
|---|---|---|---|
| S1–S4 | See D1, A1, D3, S4 above | FAIL | PASS |
| S5 | Gateway error log wrote presigned signatures; gateway resolved MinIO once (502 after a restart) — fixed in the pass before this review's baseline; **regression checks added here** (MinIO recreated, gateway follows; no signature in logs) | FAIL | PASS |
| S6 | 19 fixable HIGH/CRITICAL in the API image, 36 in the gateway, 33 in PostgreSQL | FAIL | WARNING → see 5.8 |
| S7 | Dependency advisories (`minio` chain, `effect`) | WARNING | WARNING — 3 accepted high with expiry 2027-03-01 |
| S8–S13 | `no-store`, immutability triggers, Swagger off, Keycloak events, container limits, body limit | WARNING | PASS |
| S15 ◆ | API runtime image shipped jest/babel/swc (412 top-level packages, 717 MB) | FAIL | PASS — production-only install (268 modules, image 865 → 737 MB) |
| S16 ◆ | Time-boxed Trivy exception used a path that does not exist in the image → CI would fail on an accepted finding | FAIL | PASS (verified locally) |
| S17 ◆ | The running Keycloak image was a stale build of tag 26.8.2 (5 more fixable OpenJDK findings, 1 critical) | FAIL | WARNING — refreshed and re-verified; `infra:rebuild` pulls it now; 4 high remain upstream |
| P1 | **No privacy notice / consent flow; legal basis undecided** | FAIL | **FAIL (open; launch blocker, product/legal)** |
| P2–P6, P8 | No data-subject-request tooling (procedures written, unexecuted); retention not implemented; WORM vs erasure; no DPIA/RoPA/breach runbook; minimisation (full name, IP in audit); push channel will add cross-border processors | WARNING | WARNING |
| P7 | No trackers, analytics, external geocoder or external AI; location not sent to third parties | – | PASS |
| OWASP | API Top 10 (2023): 10 risks assessed — 9 PASS (API2, API4 and API8 with WARNING notes), 1 WARNING (API6); ASVS families V1–V14 assessed | – | see security review |
| T1–T18 | STRIDE rows: 5 PASS, 13 WARNING, 0 FAIL, 0 unclassified | – | see threat model |

### 5.8 DevOps, supply chain and deployment ([container-security](../devops/container-security.md), [ci-cd](../devops/ci-cd.md), [deployment-readiness](../devops/deployment-readiness.md))

| ID | Finding | Initial | Final |
|---|---|---|---|
| C1 | Image scans (Trivy, fixable HIGH/CRITICAL): API 1 critical + 18 high → **0 unaccepted** (1 accepted, expiring); gateway 6 + 30 → **0**; PostgreSQL 1 + 32 → **0 outside the base image's `gosu`** (26 in `gosu`, reachability very low); Keycloak 9 on the running (stale) tag → **4 high after pulling the rebuilt tag** (upstream: RHEL `sqlite-libs`, `guava`) ◆; MinIO 0 | FAIL | WARNING (residual items named, none silently ignored) |
| C2 | Compose: memory/PID/CPU limits on all services, `cap_drop: ALL` on API/MinIO/gateway, read-only root FS on API/gateway, `no-new-privileges`, no host ports on the internal services | WARNING | PASS (verified by `infra:verify`); postgres/keycloak not read-only/cap-dropped → WARNING |
| C3 | CI workflow (lint, typecheck, unit, integration, e2e, build, `npm audit` gate, secret scan, Trivy config + image scans, SBOM, docs check) + Dependabot | missing | **defined; never run on a runner → NOT VERIFIED** (every command was run locally) |
| C4 | Images pinned by digest/signed; mirror registry | – | WARNING |
| C5 | Kubernetes readiness: probes, env validation, JSON logs, metrics port, stateless processes, job-based migrations/roles — checked as design against code and Compose; **nothing deployed**; `infrastructure/kubernetes/` is still a placeholder | – | PASS (structure) / NOT VERIFIED (cluster, mesh, PgBouncer, draining) |
| C6 | Secrets only via environment; no secret manager; no TLS locally; dev Keycloak | – | WARNING — **production blockers listed in deployment-readiness** |
| C7 | SBOM (CycloneDX, 1 664 components); LGPL libvips notice for `sharp` | – | PASS / WARNING (legal) |

### 5.9 Observability and Phase 7 readiness ([observability](../observability/observability-architecture.md), [phase-7-readiness](../notifications/phase-7-readiness.md))

| ID | Finding | Final |
|---|---|---|
| O1–O3 | JSON logs with redaction and correlation/trace/span ids; Prometheus metrics with low-cardinality labels on an internal port; liveness vs readiness separated and never rate limited | PASS |
| O4–O7 | W3C trace context joined but **no span export** (OpenTelemetry SDK deliberately not installed — see ADR-0013); no DB-pool/MinIO metrics; the app sends no `traceparent`; no dashboards, alerts or log pipeline | WARNING |
| O8 | Behaviour behind Istio/Kiali | NOT VERIFIED |
| N1 | Phase 7 foundation: single after-commit seam, ids-only events, outbox-friendly atomic claims, durable-job pattern, grant model, metrics/rate limits | PASS |
| N2 | Notification tables, device registry, providers, push permission flow | not built (design only) |
| N3 | FCM/APNs behaviour, token lifecycle on real devices | NOT VERIFIED |

## 6. What the review changed (summary; exact lists in the [change log](pre-phase-7-change-log.md))

* **Database:** 2 additive migrations with tested rollbacks; runtime role + `db-roles` job; triggers; UUIDv7; `tg_point()`; offsets and provenance columns; constraints and indexes.
* **API:** rate limiting, body limit, `no-store`, trace context, metrics, Keycloak events, evidence list endpoints, video resolution/FPS, thumbnail sweep; additive contract changes only.
* **Mobile:** time offsets, location provenance, stall watchdog, automatic retries, timer fix.
* **Infrastructure:** limits, capability drops, production-only API image, rebuilt PostgreSQL image, regression checks for gateway behaviour.
* **Tooling:** encrypted backup + restore verification + migration rollback verification, `audit:gate`, SBOM, docs checker, generated API inventory, ESLint, CI workflow, Dependabot.
* **Documentation:** 30 new Markdown documents (3 ADRs, the four reports and the recovery plan, two generated inventories), 10 updated; the numbers in them come from executions recorded in the test report. Totals of the change: 74 files added, 66 modified, 0 removed.

## 7. Remaining issues and risks (ranked)

1. **P1 — no privacy notice/consent and no decided legal basis** (FAIL). Blocks any pilot; shapes Phase 7 (push uses foreign processors).
2. **No TLS and development-mode Keycloak** — tokens, presigned URLs and media cross the network in clear text outside localhost. Blocking for any non-local deployment.
3. **Authenticity of evidence and location is not verifiable** (device-controlled). Hashing proves integrity only. Mitigation is labelling + human review; stronger provenance is a product decision with privacy cost.
4. **No malware scanning**, shallow media validation — reviewers open untrusted files.
5. **Audit trail not tamper-evident; no Object Lock / encryption at rest** — an owner credential can still destroy or rewrite data.
6. **Abuse of the reporting flow** (mass or malicious reports) — only rate limits and accounts; no abuse scoring.
7. **Never exercised:** CI on a runner, real devices, real Google sign-in, load/scale, WORM deletion, mesh/Kubernetes, PgBouncer.
8. Accepted dependency/base-image advisories with expiry (minio chain, `gosu`, Keycloak 4 high, unfixable Debian items); `pg` pinned below 9.
9. Process-local rate limits and caches when more than one API replica runs.
10. Operational: first recovery point holds `.env` inside an encrypted archive; backup scheduling, key escrow and WAL archiving are organisational.

## 8. Phase 7 readiness decision

**Decision: ready to begin Phase 7 after explicit approval, conditional on three product decisions** — whether push via FCM/APNs is acceptable at all (cross-border processors, KVKK), whether Firebase/Apple credentials exist, and the notification content policy. A push-less variant (in-app inbox only) is a strict subset of the designed architecture, so the decisions change scope, not foundation.

What Phase 7 can rely on (verified): the after-commit notification seam; transactional outbox style (atomic claims, idempotency keys, same-transaction audit); a durable-job pattern without a broker (DB status + sweep + metrics); explicit runtime grants (a new table is invisible until reviewed); rate limits, trace ids and metrics; env validation; tested migrations with rollback.
What Phase 7 must add (not built): notification/device/delivery tables and grants, worker process with its own egress path, provider adapters with circuit breaker and dead-letter, server-side preferences and consent record, mobile permission flow (development client — not testable here), allow-listed generic payloads (no plates, names, coordinates or descriptions — binding rule).

**Phase 7 has not been started and will not start without explicit user approval.**
