# Observability architecture

Review date: 2026-12-02 · ADR: [ADR-0013](../adr/0013-api-hardening-and-observability.md) · Code: `common/http/trace-context.ts`, `common/logging`, `metrics/`, `health/` · Tests: `observability.int-spec`, `trace-context.spec`, `common.spec`.
Principle for the local MVP: **prepare, do not install infrastructure** — what a cluster's monitoring needs from the application is present; the collectors, dashboards and mesh are not part of this repository.

## 1. Implemented now

| Signal | Mechanism | Detail |
|---|---|---|
| **Structured logs** | pino JSON to stdout (`LOG_PRETTY` is dev-only) | fields: `time` (UTC ISO), `level`, `service`, `correlationId`, `trace_id`, `span_id`, `req.method`, `req.url` (no query), `res.statusCode`, `responseTime`; level by outcome (5xx error, 4xx warn); **redaction** of `authorization`, `cookie`, `set-cookie`, e-mail, password, token fields |
| **Request correlation** | `X-Correlation-Id` (client-supplied if 8–100 safe characters, else generated) on every response, log line, error body and audit row | |
| **Trace context** | W3C `traceparent` parsed (malformed/oversized/injected values ignored), the API starts its own span id, returns `X-Trace-Id`, logs `trace_id`/`span_id` (OpenTelemetry log-correlation names) | joined traces survive an ingress/sidecar hop; the API does not yet call other services with a `traceparent` (its dependencies are not traced services) |
| **Metrics** | `prom-client`, Prometheus exposition on **its own port 9464** (`METRICS_PORT`, `METRICS_HOST`; 0 = off); not published by Compose, not routed by any ingress, not reachable on the public API port (tested) | catalogue below |
| **Health and readiness** | `GET /api/v1/health/live` (process), `GET /api/v1/health` (database + PostGIS + three buckets, 503 if any is down); never rate limited | used by Compose/Kubernetes probes |
| **Security events** | Keycloak event log (logins, failures, refresh, revocation, account changes; 30 days) · `audit_logs` (business events incl. evidence downloads) | |

### Metric catalogue

| Metric | Type | Labels | Meaning / what to alert on |
|---|---|---|---|
| `http_server_request_duration_seconds` | histogram | `method`, `route` (pattern, e.g. `/api/v1/reports/:reportId`, or `unmatched`), `status_class` | latency and error rate per route. Alert: 5xx ratio > 1 % for 5 min; p95 > 1 s |
| `http_server_requests_in_flight` | gauge | – | saturation |
| `tg_rate_limited_total` | counter | `scope` (`ip`/`user`) | spike = abuse or a wrong `TRUST_PROXY_HOPS` (all clients behind one address) |
| `tg_upload_authorizations_total` | counter | `mode` (`single`/`multipart`) | upload volume; sudden drop = broken app/gateway |
| `tg_evidence_verification_total` | counter | `result` (`verified`, `evidence_integrity_failed`, `evidence_type_mismatch`, `evidence_duration_exceeded`, `evidence_unreadable`, `incomplete`) | spike in integrity/type failures = a client bug or an attack; `incomplete` ratio = unreliable networks |
| `tg_evidence_verified_bytes_total` | counter | – | storage growth |
| `tg_thumbnail_jobs_total` | counter | `result` (`ready`, `skipped`, `failed`, `recovered`) | `failed` > 0 sustained = decoder problem; `recovered` > 0 = the API restarted mid-job |
| `tg_reports_submitted_total` | counter | – | business throughput |
| `tg_api_process_*`, `tg_api_nodejs_*` | default | – | CPU, RSS, event-loop lag (alert on lag p99 > 100 ms), GC, handles |

Cardinality rule (tested): labels are patterns and enums — **never** ids, users, IPs or e-mail addresses.

## 2. Error tracking

Unhandled errors are logged at `error` with the exception, `correlationId` and `trace_id` by `AllExceptionsFilter`, and counted as `status_class="5xx"`. That is enough to search by the id a user reports.
A dedicated error tracker would plug into the same filter; **only self-hosted** tools (Sentry/GlitchTip on-prem) fit the project's on-premise rule ([ADR-0003](../adr/0003-on-premise-no-external-ai-apis.md)) — no SaaS SDK was added. The mobile app has **no crash reporting** (and no analytics): adding one is a privacy decision ([privacy-review](../security/privacy-review.md)).

## 3. Why the OpenTelemetry SDK is not installed (yet)

Exporting spans needs (a) the SDK and an OTLP exporter, (b) an **ESM loader hook** (`--import`), because the API is ESM-only and auto-instrumentation patches modules at load time, (c) a collector to receive the data. None exists in the local MVP, and (b) is a startup-path change that deserves a deliberate rollout.
Everything the SDK would *consume* is ready: trace ids on logs, the propagation header handling, route patterns for span names, `service` name. **Plan:** `@opentelemetry/sdk-node` + `@opentelemetry/exporter-trace-otlp-http`, instrumentations for `http`, `express`, `pg` (Prisma's driver adapter) and `undici`; `OTEL_SERVICE_NAME=trafik-gozu-api`, `OTEL_EXPORTER_OTLP_ENDPOINT` to the collector;
parent-based sampling (e.g. 10 %) with 100 % of errors via tail sampling in the collector; the SDK must reuse the `traceId` the middleware already parsed (one trace id per request). Classification: **PARTIAL — propagation and correlation implemented, SDK/exporter NOT implemented**.

## 4. Target architecture (future Kubernetes, Istio, Kiali)

```mermaid
flowchart LR
  app[Mobile app] -- "HTTPS + traceparent" --> ing[Ingress / Istio gateway]
  ing --> api[API pod<br/>logs · /metrics :9464 · traceparent]
  ing --> gw[Storage gateway]
  api --> pg[(PostgreSQL)]
  api --> minio[(MinIO)]
  api -. "OTLP (future SDK)" .-> otel[OpenTelemetry Collector]
  envoy[Envoy sidecars] -. "mesh telemetry" .-> prom
  otel --> tempo[Grafana Tempo / Jaeger]
  api -- "scrape :9464" --> prom[Prometheus]
  pg -- "postgres_exporter" --> prom
  minio -- "MinIO metrics" --> prom
  stdout[container stdout JSON] --> agent[Log agent] --> loki[Loki / log store]
  prom --> graf[Grafana dashboards]
  tempo --> graf
  loki --> graf
  prom --> alert[Alertmanager]
  prom --> kiali[Kiali topology & health]
```

| Component | Role | Integration point already present |
|---|---|---|
| Prometheus | scrape metrics | port 9464, Prometheus text format; pod annotation or `ServiceMonitor` |
| Grafana | dashboards/alerts | suggested panels: request rate/latency/5xx by route, rate-limited by scope, evidence verification outcomes, thumbnail outcomes, event-loop lag, DB pool usage (add), readiness |
| OpenTelemetry Collector | receive OTLP, sample, fan out | env-configured exporter (future) |
| Jaeger or Grafana Tempo | trace storage/search | search by `trace_id` found in a log line or `X-Trace-Id` |
| Istio + Kiali | traffic topology, mesh metrics | `traceparent` handling in the app; Kiali needs the standard `app`/`version` labels on pods (deployment task) |

Sample scrape job and alert rules (not deployed):

```yaml
- job_name: trafik-gozu-api
  kubernetes_sd_configs: [{ role: pod }]
  relabel_configs:
    - { source_labels: [__meta_kubernetes_pod_label_app], regex: trafik-gozu-api, action: keep }
    - { source_labels: [__address__], regex: '([^:]+)(?::\d+)?', replacement: '$1:9464', target_label: __address__ }
# alerts
- alert: ApiHighErrorRate
  expr: sum(rate(http_server_request_duration_seconds_count{status_class="5xx"}[5m])) / sum(rate(http_server_request_duration_seconds_count[5m])) > 0.01
  for: 5m
- alert: EvidenceIntegrityFailures
  expr: sum(increase(tg_evidence_verification_total{result=~"evidence_integrity_failed|evidence_type_mismatch"}[15m])) > 20
- alert: ThumbnailJobsFailing
  expr: sum(increase(tg_thumbnail_jobs_total{result="failed"}[30m])) > 5
```

## 5. Findings

| # | Finding | Class |
|---|---|---|
| O1 | JSON logs with redaction, correlation id, trace/span ids | **PASS** |
| O2 | Metrics on an internal port with low-cardinality labels; business and security counters | **PASS** |
| O3 | Health vs readiness separated, dependency-aware, exempt from rate limiting | **PASS** |
| O4 | W3C trace context joined and logged; **no span export** (SDK absent by decision) | **WARNING** |
| O5 | No DB pool or MinIO client metrics yet; no `postgres_exporter`/MinIO metrics config | **WARNING** |
| O6 | The mobile app does not send `traceparent` and has no crash reporting | **WARNING** |
| O7 | Dashboards, alert rules and a log pipeline do not exist in the repository | **WARNING** (deployment phase) |
| O8 | Behaviour behind Istio/Kiali | **NOT VERIFIED** |
