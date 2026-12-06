# ADR-0013: API hardening and observability foundation

- Status: Accepted
- Date: 2026-12-02
- Extends: [ADR-0007](0007-backend-nestjs-modular-monolith.md), [ADR-0009](0009-authentication-keycloak-oidc.md)

## Context

The review found no rate limiting (OWASP API4), no explicit request-size limit, responses without `Cache-Control`, no trace context, no metrics, and an API whose OpenAPI path parameters were named inconsistently (`{id}` vs `{evidenceId}`).

## Decision

1. **Rate limiting in two stages**, implemented in `common/rate-limit`: a per-IP guard **before** authentication (all routes share one budget, default 600/min) so token-guessing and JWT-verification floods are cut cheaply, and a per-user, per-route guard **after** authentication (120/min; **write** budget 30/min for create/submit/authorize/complete/download-url). Sliding-window counter,
   process-local store behind a `RateLimitStore` interface (Redis later). `429 RATE_LIMITED` in the standard envelope with `Retry-After` and `RateLimit-*` headers; health probes exempt; `TRUST_PROXY_HOPS` governs which `X-Forwarded-For` entry is trusted.
   **Why not `@nestjs/throttler`:** its published build is CommonJS and `require()`s `@nestjs/common`, which is ESM-only in NestJS 12 — it failed to load under the project's ESM Jest setup and would have depended on Node's `require(esm)` in production. A 150-line dependency-free implementation with tests is the smaller risk.
2. **Request limits:** JSON body ≤ 100 kB (`REQUEST_BODY_LIMIT`; evidence bytes never use JSON), `Cache-Control: no-store` on every API response, Swagger UI **off by default in production**.
3. **Route naming:** every resource id is named by its resource (`{reportId}`, `{evidenceId}`, `{uploadId}`); URLs are unchanged. Evidence got its missing read endpoints (`GET …/evidence`, `…/evidence/{evidenceId}`).
4. **Trace context:** W3C `traceparent` is parsed (malformed values ignored), the trace id is returned as `X-Trace-Id` and added with `span_id` to every log line (`trace_id`, `span_id` — OpenTelemetry log-correlation names).
5. **Metrics:** Prometheus text on a **separate internal port** (9464, never published/routed), labels are low-cardinality route *patterns* (never ids, users or IPs).
6. **OpenTelemetry SDK is deliberately not installed.** What a mesh/collector needs — W3C propagation, correlation fields, metrics — is present; exporting spans requires the SDK, an ESM loader hook and a collector that does not exist in the local MVP. Integration plan: [observability-architecture](../observability/observability-architecture.md).
7. **Keycloak event logging** enabled (logins, failures, refresh/revocation, account changes; 30 days; admin events without payloads).

## Consequences

* In-memory limits multiply with replicas (N× the budget) — use the ingress limit too, or the Redis store, before scaling out.
* Behind a proxy the setting `TRUST_PROXY_HOPS` **must** be right: too low = all clients share the proxy's bucket (self-inflicted denial of service), too high = clients can spoof their address.
* The documentation drifts less: the API inventory is generated from the OpenAPI snapshot, which a test compares with the running API.
