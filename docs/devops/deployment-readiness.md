# Deployment readiness (Kubernetes preparation — nothing is deployed)

Review date: 2026-12-02 · Scope: what must be true for the Compose stack to move to Kubernetes (on-prem), with or without Istio/Kiali. **No cluster was used; every statement about Kubernetes is a design check against the code and the Compose file, not an observation.**
Classes: **PASS** (the code/config already behaves that way, verified) · **WARNING** (works, needs a decision/adaptation) · **FAIL** · **NOT VERIFIED**.

## 1. Twelve-factor and platform checks

| Topic | State | Detail |
|---|---|---|
| Configuration via environment, validated at start | **PASS** | `config/env.ts` validates every variable with class-validator; the app **refuses to start** on invalid/missing configuration; production additionally requires an `https://` OIDC issuer |
| Secrets | **WARNING** | passed as environment variables today. Kubernetes: `Secret` mounted as env or files, ideally from an external secret manager (Vault/ESO); the API holds no root credentials; three distinct storage identities (API, presign, root-in-init) and two DB identities (owner, runtime) map to four secrets |
| Stateless processes | **WARNING** | all durable state is in PostgreSQL/MinIO. **Process-local state:** rate-limit counters, the 30 s category cache, in-flight thumbnail jobs, JWKS cache. Correct per pod; with N replicas the rate limits become N× (use the ingress limit and/or a shared `RateLimitStore`) |
| Health probes | **PASS** | liveness `GET /api/v1/health/live` (no dependencies), readiness `GET /api/v1/health` (database, PostGIS, three buckets; 503 when down); never rate limited; Compose already uses readiness. Add a startup probe (`/health/live`, generous period) for the cold start |
| Graceful shutdown | **PASS** (hooks) / **NOT VERIFIED** (draining) | `enableShutdownHooks()`: SIGTERM disconnects Prisma, closes the metrics server and awaits in-flight thumbnail jobs; draining of long uploads under load was not tested. Set `terminationGracePeriodSeconds` ≥ the longest proxied upload you accept (the direct uploads do not pass the API) |
| Logging | **PASS** | JSON to stdout with `correlationId`, `trace_id`, `span_id`; redaction; no log files |
| Metrics | **PASS** | Prometheus text on port 9464 (own port, never exposed by a Service/Ingress; `ServiceMonitor` or pod annotations) |
| Resource limits | **PASS** (values), **WARNING** (requests) | limits taken from measurements (API 1 GiB/2 CPU, gateway 128 MiB/1 CPU, MinIO 1 GiB, PostgreSQL 1 GiB, Keycloak 1.5 GiB); requests must be chosen from observed use under load |
| Non-root, read-only, capabilities | **PASS** for API and gateway (uid 1000/101, read-only root FS, all capabilities dropped, `no-new-privileges`); PostgreSQL/Keycloak **WARNING** ([container-security](container-security.md)). Target: Pod Security Standard *restricted* |
| Network isolation | **PASS** (design) | `tg_internal` has no egress and no host ports; translate to `NetworkPolicy`: API → PostgreSQL, MinIO, Keycloak only; gateway → MinIO only; nothing → internet except Keycloak's Google brokering (egress policy) |
| Horizontal scaling of the API | **WARNING** | safe for correctness: claims use atomic `UPDATE … WHERE`, idempotency keys are DB-unique, evidence promotion is idempotent; the thumbnail **sweep** may run on several pods at once (idempotent upserts, wasted work only) |

## 2. Compose → Kubernetes mapping

| Compose service | Kubernetes object | Notes |
|---|---|---|
| `postgres` | managed PostgreSQL or an operator (CloudNativePG/Zalando) — not a hand-made StatefulSet | PostGIS extension image required; PITR/WAL archiving (closes the RPO gap in [backup-restore](../database/backup-restore.md)); the runtime pool = replicas × `DATABASE_POOL_MAX` must stay below `max_connections` (add PgBouncer when it does — **NOT VERIFIED** with the `pg` adapter) |
| `minio` (+ `minio-init`) | MinIO operator / distributed MinIO, or any S3-compatible store; `minio-init` → a post-install `Job` | buckets, versioning, lifecycle and the two least-privilege users are created by that job; Object Lock vault bucket decision pending ([evidence-architecture](../media/evidence-architecture.md)) |
| `keycloak` (+ `keycloak-db-init`, `keycloak-config`) | Keycloak operator / StatefulSet in production mode (not `start-dev`), own database, TLS hostname, clustering cache | realm import + `keycloak-config` as `Job`s; dev-realm leftovers must be removed ([authentication](../security/authentication.md)) |
| `api-migrate` | pre-upgrade `Job` / Helm hook, **runs before** the new API pods | rollback scripts per migration exist (`prisma/rollbacks/`); migrations are additive so old pods keep working during a rolling update |
| `db-roles` | `Job` after `api-migrate` (re-applies grants) | needed after every migration; a new table is invisible to the runtime role until then (deny by default) |
| `api` | `Deployment` (≥ 2 replicas), `Service`, HPA on CPU/requests | env from ConfigMap + Secret; `TRUST_PROXY_HOPS` **must** equal the number of proxies in front (ingress = 1) or rate limiting and audit IPs are wrong |
| `storage-gateway` | `Deployment` + `Service`; reached through the Ingress | the signed host must equal the public host: set `STORAGE_PUBLIC_URL` to the public HTTPS name and make the ingress preserve the `Host` header; request-body cap ≥ one multipart part |
| public edge | `Ingress` with TLS (cert-manager) for API, Keycloak and the gateway | **TLS is mandatory**; HSTS; ingress-level rate limits as a second layer |
| backups | `CronJob` running `scripts/backup.sh`-equivalent (pg_dump + object copy) to an off-site, encrypted target | scheduling and retention are not in the repository |
| volumes | `PersistentVolumeClaim`s for database and object store | encrypted storage class |

## 3. Istio / Kiali (preparation only)

* **Trace context:** the API joins W3C `traceparent` from the sidecar and logs `trace_id`/`span_id`; spans themselves are produced by the sidecar. Application-level spans need the OpenTelemetry SDK ([observability-architecture](../observability/observability-architecture.md)).
* **mTLS (STRICT):** compatible with API ↔ PostgreSQL/MinIO/Keycloak only if those workloads are in the mesh or excluded explicitly; the **presigned URL flow must not be broken by the mesh**: the gateway/ingress must pass the original `Host` header and the signature query string untouched.
* **AuthorizationPolicy:** keep the API's own authorization authoritative (JWT validation in the app is not replaced by the mesh); use mesh policies for *who may call the API* and for egress control.
* **Kiali:** the three HTTP services (API, gateway, Keycloak) and the database/object-store TCP edges will appear; the internal `/metrics` port must not be part of any VirtualService.
* Not verified: any behaviour inside a mesh.

## 4. Readiness decision

| Requirement | Status |
|---|---|
| Health/readiness/liveness endpoints, config validation, JSON logs, metrics port | **PASS** |
| Container hardening of the services we build; resource limits | **PASS** |
| Migrations as an ordered, reversible job; roles job | **PASS** |
| Backups and a rehearsed restore | **PASS** (scripts) / scheduling **WARNING** |
| Horizontal scaling with correct rate limiting | **WARNING** (shared store or ingress limits) |
| TLS, production Keycloak, external secrets, image digests/registry | **WARNING** — *blockers for any real deployment* |
| Behaviour in a cluster / mesh; PgBouncer; draining under load; load capacity | **NOT VERIFIED** |

**Conclusion:** the application is *structured* for Kubernetes (stateless processes, probes, env config, metrics, jobs) and no code change is known to be needed first; the deployment manifests, TLS, secret management and the items above are the work of the deployment phase. `infrastructure/kubernetes/` still contains only a placeholder.
