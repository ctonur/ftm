# Current architecture

State after the pre-Phase-7 review, 2026-12-02. Earlier overview: [overview.md](overview.md). Service-by-service: [service-inventory](service-inventory.md). Message flows: [communication-flow](communication-flow.md). Module design: [backend-module-design](backend-module-design.md).

## 1. Original assessment (before the review)

The task assumed *"Phases 1–6 have already been implemented"*. **The repository contains Phases 1–5.** `services/ai-service/` and `services/media-service/` hold only a README ("not implemented"), `apps/admin-web/` likewise; there is no FastAPI code, no Phase-6 documentation or test report, no file changed after the Phase-5 report, and no git history (no commit exists). This review therefore assessed what is actually present and treats the Python AI service as **not implemented** (its requirement "stay independent" is a design constraint, not a verified property). *(Numaralandırma notu, TG-0028: burada "Phase 6" o günkü görev metnindeki AI servisi fazıdır. Güncel planda Faz 6 = GPS, tarih ve zaman, bkz. [phase-6-gps-time](../phases/phase-6-gps-time.md). AI ilk dilimi TG-0027.)*

Assessment of what *was* there: a sound modular monolith and a working, well-tested reporting flow (create → direct upload → verification → submit → review), with these structural weaknesses: API running as database superuser; no rate limiting; coordinates not validated at the database; client time zone lost; evidence order non-deterministic; image/dependency vulnerabilities; a gateway that broke when MinIO restarted and logged presigned signatures; no CI, no backups, no lint, no metrics/trace context; documentation not checked against the code. All are addressed or classified in [pre-phase-7-review](../reviews/pre-phase-7-review.md).

## 2. System context

```mermaid
flowchart TB
  citizen([Citizen]) --> app
  reviewer([Reviewer / Admin<br/>console not built]) -.-> api
  subgraph phone["Citizen's phone"]
    app[Expo / React Native app<br/>local drafts · camera · GPS]
  end
  subgraph edge["Edge (loopback locally, TLS ingress in production)"]
    kc[Keycloak 26.8.2<br/>OIDC · PKCE · Google brokering]
    gw[Storage gateway<br/>nginx 1.31.7 · presigned-only]
    api[API · NestJS 12 modular monolith<br/>Node 22]
  end
  subgraph internal["internal network – no internet, no host ports"]
    pg[(PostgreSQL 17 + PostGIS 3.7)]
    minio[(MinIO<br/>originals · staging · derived)]
  end
  google[(Google Identity<br/>optional)]
  ai[[AI service – NOT IMPLEMENTED<br/>advisory only, on-prem]]
  app -- OIDC --> kc
  kc -. brokering .-> google
  app -- "REST /api/v1 (JWT)" --> api
  app -- "presigned PUT" --> gw --> minio
  api -- JWKS --> kc
  api -- "SQL (least-privilege role)" --> pg
  api -- S3 --> minio
  api -. "future" .-> ai
  kc --> pg
```

## 3. Components and technology (versions as installed)

| Layer | Technology |
|---|---|
| Mobile | Expo SDK 58 (expo 58.0.26), React Native 0.88, React 19.3, Expo Router, TanStack Query, Zustand, React Hook Form + Zod; camera/picker/location/file-system modules; secure token storage in the OS keystore |
| API | Node 22, **NestJS 12.6** (ESM), TypeScript 6, Prisma 7.10 with the `pg` driver adapter, `jose` (JWT), pino, `prom-client`, `sharp` 0.35 (thumbnails), minio-js 8.0.7 |
| Database | PostgreSQL 17.12 + PostGIS 3.7 (own image: multi-arch), separate owner and runtime roles |
| Object storage | MinIO RELEASE.2026-11-12 (Chainguard build) behind an nginx 1.31.7 gateway for devices; three buckets |
| Identity | Keycloak 26.8.2, realm `trafik-gozu`, public PKCE client |
| Packaging | Docker/Podman Compose (`infrastructure/docker`), multi-stage non-root API image; CI workflow defined (not yet run on a runner) |

## 4. Data and trust

* **Authoritative stores:** PostgreSQL (reports, locations, evidence metadata and hashes, audit trail, Keycloak's own database) and MinIO (original evidence bytes). Nothing authoritative lives in a process.
* **Trust zones:** the phone is untrusted (identity from the verified token, content verified, metadata stored as a claim); the edge is hardened and rate limited; the internal network has no egress; the runtime database role cannot change the schema or the audit trail.
* **Human decision:** statuses after `submitted` are set by reviewers; there is no automatic fine or AI decision state ([ADR-0005](../adr/0005-ai-advisory-human-decision.md)).

## 5. Decisions in force

[ADR-0001–0014](../adr/README.md). This review added **0012** (database hardening), **0013** (API hardening and observability), **0014** (media processing location and storage-integrity options).

## 6. Not built (explicit)

AI/analysis service (described as "Phase 6" in the task of that day; current numbering: Faz 6 = GPS/zaman, AI first slice = TG-0027) · reviewer/admin web console · notification delivery (Phase 7) · TLS/ingress/Kubernetes manifests · object-level encryption and WORM vault · malware scanning · privacy notice and consent flow · data-subject-request tooling · OpenTelemetry span export.
