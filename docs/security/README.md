# Security & Privacy

Policy and reporting: see [/SECURITY.md](../../SECURITY.md).

**Pre-Phase-7 review (2026-12-02):** [security-review](security-review.md) (OWASP API Top 10 / ASVS, findings S1–S16),
[privacy-review](privacy-review.md) (KVKK/GDPR), [threat-model](threat-model.md) (STRIDE + abuse cases) and the executed results in
[pre-phase-7-security-report](../reviews/pre-phase-7-security-report.md). The table below lists controls verified in earlier phases **and** by this review.

## Controls in place (verified)

| Control | Where | Verification |
|---|---|---|
| No secrets committed; `.env` git-ignored | `.gitignore`, `.env.example` (CHANGE_ME only) | `npm run check:secrets` (also negative-tested with planted secrets) |
| Compose refuses `CHANGE_ME` passwords | `scripts/compose.sh` | manual |
| DB / storage not exposed on host | `docker-compose.yml` – no `ports:` | `infra:verify` "no host ports published" |
| No outbound internet from containers | `tg_internal` network `internal: true` | `infra:verify` |
| Least privilege containers | `no-new-privileges`; MinIO runs as uid 65532 | config review |
| Private evidence bucket | `minio-init` sets anonymous=none | `infra:verify` queries MinIO |
| Postgres SCRAM-SHA-256 for TCP auth | `POSTGRES_INITDB_ARGS` | config review |
| No external AI APIs | ADR-0003; secret scanner flags `sk-…` keys | review + scanner |
| No automatic fines | ADR-0005; no such status in domain types | unit test |
| No fake sessions | Login placeholder does not create a session | unit test |
| Real authentication (OIDC, Authorization Code + PKCE S256, public client, no secret in app) | Keycloak realm, `expo-auth-session` | real-Keycloak integration tests |
| Default-deny API; strict JWT validation (sig/JWKS, alg allow-list, iss, aud, exp/nbf, typ, sub) | `AuthGuard`, `TokenVerifierService` | 15 unit + integration tests |
| Never trust client-supplied user ids | identity only from token `sub`; `X-User-Id` removed | integration tests |
| Authorization from current token roles, not DB | `@Roles`, report policy | integration tests |
| Refresh-token rotation & reuse detection; logout ends session | Keycloak realm settings | real-Keycloak tests |
| Tokens on device: refresh token in OS keystore only, access token in memory | `expo-secure-store` | mobile unit tests |
| Brute-force protection, password policy | Keycloak realm | config review |
| Keycloak isolated DB role (non-superuser) | `keycloak-db-init` | `infra:verify` |
| API: citizens see only own reports; others' ids → 404 | `ReportsService.findVisible` | integration tests |
| API: review decisions only by reviewers; AI status system-only | `report-status.policy.ts` | unit + integration tests |
| API: mass-assignment guard | ValidationPipe `whitelist` + `forbidNonWhitelisted` | integration test |
| API: SQL injection safe | Prisma queries + tagged-template raw SQL only | code review |
| API: no internals in errors | `AllExceptionsFilter` returns code/message only; details logged | integration tests |
| API: log redaction & log-injection guard | pino `redact` (authorization, cookie, email, password, token); correlation id sanitised | unit test |
| API: security headers | helmet (CSP, nosniff, no `x-powered-by`) | integration test |
| API container hardening | non-root `node` user, `read_only` FS, `no-new-privileges`, internal network | `infra:verify` |
| Audit trail integrity | `audit_logs` UPDATE/DELETE/TRUNCATE blocked by DB triggers | integration test |
| Evidence integrity metadata | SHA-256 hex CHECK constraint; server-generated storage keys | integration tests |
| **Evidence integrity end-to-end** | SHA-256 computed on device (`File.digest`) and again while streaming to MinIO; mismatch → object deleted, 422, audited `evidence.integrity_failed`; DB CHECK `UPLOADED ⇒ server_sha256 = sha256` | integration tests (tampered bytes, oversize, interrupted upload), `e2e:report` |
| **Original evidence preserved, EXIF not stripped** | raw-byte PUT (no form/re-encode), picker `quality:1` / `Current` / `Passthrough`, `UploadType.BINARY_CONTENT` | integration test reads the object back from MinIO byte-for-byte; `e2e:report` |
| Server-side upload validation | Content-Type must equal declared type (415), `Content-Length` required (411) and equal to declared size, body capped at declared size (413), MIME allow-list, ≤ 500 MB | integration tests |
| Versioned evidence bucket | `minio-init` `mc version enable` – overwrites/deletes keep prior versions | `infra:verify` |
| **API storage least privilege** | own MinIO user `tg-api`, policy `tg-api-evidence`: object get/put/delete/version + multipart on evidence buckets only; root credentials stay with the init job | `infra:verify` (cannot create buckets, make public, suspend versioning) |
| **No permanent storage credentials on devices** | URLs are signed for ONE object + ONE method with a dedicated presign identity (policy: PUT staging, GET originals/derived – no list/delete/overwrite); API container has no MinIO root credentials | `infra:verify` (presign user limits, no root creds in API), integration tests (no secret in responses) |
| **Short-lived signed URLs** | upload 15 min, download 5 min (`UPLOAD_URL_TTL_SECONDS`, `DOWNLOAD_URL_TTL_SECONDS`); expiry enforced by MinIO | `signed-url-expiry.int-spec` (expired upload, part and download URLs → 403) |
| **Storage gateway** (device-facing proxy) | presigned requests only (no `Authorization` header), PUT → staging keys only, GET → original/derived keys only, body cap, no listing/console/admin, no signatures in logs (access log without query, error log `crit`), MinIO address re-resolved every 10 s | `infra:verify` (12 checks incl. recreating MinIO and scanning the logs), integration tests (forged signature, other object, wrong method, listing, leaked API credentials → 403) |
| **Staging before evidence** | devices write only to `<bucket>-uploads`; the API verifies, then copies server-side pinned to the verified ETag → only verified bytes become evidence | integration tests (tampered, truncated, replaced bytes) |
| **Content validation** | magic bytes must match the declared type (executable/HTML renamed `.jpg` rejected), video duration read from the container (device cannot understate it), 500 MB / category limits | unit tests (type detection, `mvhd`) + integration tests |
| **Secure evidence download** | presigned GET pinned to the verified version, forced `attachment` with a server-chosen file name, `no-store`; reporter or reviewers of submitted reports only; every issuance audited | integration tests (other citizen / anonymous / reviewer-on-draft → 404/401) |
| Derived previews carry no metadata | thumbnails re-encoded without EXIF/GPS, stored in a separate bucket; originals untouched | integration tests + `e2e:report` |
| Upload abuse limits | ≤ 20 attempts per evidence; superseded/expired references aborted; staging objects expire after 1 day | integration tests, `infra:verify` (lifecycle rule) |
| Duplicate-submission protection | `Idempotency-Key` → unique `(reporter_id, client_request_id)`; idempotent submit; single-flight client engine + synchronous UI guard | API integration (5 concurrent creates → 1 report) + mobile tests |
| Draft privacy | drafts only visible to their reporter (reviewers get 403/404); local drafts scoped to the logged-in `sub`, deleted after verified submit | integration + mobile tests |
| No location leak to third parties | no `reverseGeocodeAsync` (would send coordinates to Google/Apple) | code review (ADR-0010) |
| No implied official acceptance | statuses/texts state reports are not accepted by EGM; no fine status | unit tests (wording), mobile tests |

| **Database role separation** | the API connects as `tg_api` (no DDL/superuser, explicit grants re-applied by the `db-roles` job); the owner role is used by the migration and role jobs only | `infra:verify` (privileges, no owner credentials in the API container), integration tests run as `tg_api` ([ADR-0012](../adr/0012-database-hardening.md)) |
| **Tamper protection of evidence and history** | `audit_logs` and `report_status_history` append-only by privilege **and** trigger; verified-evidence fingerprint immutable; hard deletes blocked (superuser-only opt-out) | `database-hardening.int-spec`, `infra:verify` |
| **Validated coordinates** | `tg_point()` rejects out-of-range input before the geography cast | `database-hardening.int-spec`, `location-time.int-spec` |
| **Rate limiting** | per IP before authentication, per user and route, stricter for expensive writes; `429` + `Retry-After`; health and metrics never limited | `rate-limit.int-spec`, unit tests ([ADR-0013](../adr/0013-api-hardening-and-observability.md)) |
| **Request limits and cache control** | explicit JSON body limit (`413`), `Cache-Control: no-store`, Swagger off in production | `security.int-spec`, `swagger-disabled.int-spec` |
| **IDOR, mass assignment, role boundaries, injection corpus** | ownership on every object operation (404, no existence oracle), whitelist DTOs, one transition table | `security.int-spec` (47 tests) |
| **Observability without leaking data** | trace/correlation ids, redaction, metrics with route patterns only, internal metrics port, Keycloak security events, no signatures in logs | `observability.int-spec`, `infra:verify` |
| **Container hardening and supply chain** | limits, `cap_drop: ALL` where possible, production-only API image, Trivy scans, `audit:gate` with expiring exceptions, SBOM, secret scan | `infra:verify`, [container-security](../devops/container-security.md) |
| **Encrypted backups, rehearsed restore** | AES-256 + PBKDF2, no secrets inside, checksum, restore into an isolated container incl. evidence hash comparison | `npm run backup:verify` (15 checks) |

## Planned controls (not implemented yet)

- **Auth hardening:** MFA for REVIEWER/ADMIN; e-Devlet/phone verification for citizens to deter abuse; rate
  abuse scoring beyond the implemented rate limits; branded Keycloak theme; production checklist in
  [authentication.md](authentication.md#production-checklist).
- **Transport:** TLS everywhere via on-prem reverse proxy; consider certificate pinning in the app.
- **Evidence:** malware scanning, full media decoding/validation (today only magic bytes and the container
  duration are checked), EXIF GPS/time cross-checked against the reported location/time, blurring bystanders/plates
  on derived copies before any sharing (originals stay untouched), retention/lifecycle for object versions and upload history.
- **Data protection (KVKK):** privacy notice (Aydınlatma Metni) and explicit consent; retention schedule with
  automated deletion; encryption at rest (Postgres volume / MinIO SSE-KMS with on-prem KMS); access audit log.
- **Reviewer accountability:** need-to-know scoping (per-case assignment), tamper-evident (hash-chained) audit log, alerting on unusual access; RBAC and the append-only audit exist.
- **Supply chain:** pin container images by digest, sign images; run the (defined, never executed) CI workflow on a runner. Lockfile installs, dependency audit, secret scan, image scans and SBOM exist.

## Known gaps / notes

- `npm audit` reports advisories in transitive Expo/RN dev tooling. To be triaged in CI setup; not shipped in the app bundle
  unless confirmed otherwise.
- MinIO image uses `:latest` by default (Chainguard free tier). Pin by digest for any shared environment.
- The dev-ports override re-enables outbound internet for containers while active.
- Development realm only: test users, the password-grant client `trafik-gozu-dev-cli`, `exp://*` redirect URIs,
  `verifyEmail=false` (no SMTP), HTTP. All must change for production (see authentication checklist).
- Keycloak has outbound internet (Google brokering) and a loopback host port; it is the only such service.
- Access tokens remain valid until expiry (≤ 5 min) after logout; no per-request introspection.
- Swagger UI requires a relaxed CSP (`'unsafe-inline'`); disable Swagger (`SWAGGER_ENABLED=false`) on hardened deployments.
- Rate-limit counters are process-local (N API replicas = N× the budget) and the storage gateway has no per-IP limit; use ingress limits when scaling out. `TRUST_PROXY_HOPS` must match the real proxy count.
- **Local development uses plain HTTP** for the gateway and Keycloak. Presigned URLs and the media bytes are unencrypted on the network;
  terminate TLS at the gateway/reverse proxy for any shared or production deployment.
- Phones need `STORAGE_PUBLIC_URL` (and `STORAGE_GATEWAY_BIND_ADDRESS`) set to an address they can reach; the gateway then listens beyond loopback – dev only.
- The gateway shares the non-internal `tg_edge` network with Keycloak (needed to publish its port); nginx makes no outbound connections.
- A presigned URL is a bearer credential for its lifetime: anyone holding it can use it once for its single purpose. Keep TTLs short; never log full URLs (the gateway does not log query strings).
- Video/HEIC have no server-side preview; the container duration check can be fooled by a well-formed file with misleading headers (final media analysis is for the future pipeline).
- Evidence originals contain EXIF (device model, GPS, time) by design – they are personal data under KVKK and must
  only be shown to authorised reviewers; every download authorization is audited (actor, role, report, variant; never the URL); need-to-know scoping comes with the reviewer UI.
- iOS image picker re-encodes PNG files (native behaviour); hash verification still guarantees stored = sent.
- Local drafts are stored unencrypted in the app sandbox (OS file protection only) until submitted or cancelled.
