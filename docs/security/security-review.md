# Security review (pre-Phase-7)

Date: 2026-12-02 · Basis: OWASP API Security Top 10 (2023) and OWASP ASVS (control families) · Evidence: source and configuration read, **tests executed** (named below), container/dependency scans run, live configuration queried.
Companion documents: [threat-model](threat-model.md), [privacy-review](privacy-review.md), [authentication](authentication.md), [pre-phase-7-security-report](../reviews/pre-phase-7-security-report.md) (executed results).
Classes: **PASS** verified · **WARNING** recommended, not blocking · **FAIL** broken/insecure/incomplete · **NOT VERIFIED** insufficient evidence. "Initial" = before this review.

## 1. Findings that changed the system (initial → now)

| # | Finding | Initial | Fix | Now |
|---|---|---|---|---|
| S1 | The API connected to PostgreSQL as the **superuser/schema owner**: any injection or logic flaw = full database control incl. removing audit triggers | **FAIL** | least-privilege runtime role ([ADR-0012](../adr/0012-database-hardening.md)); the test-suite runs as that role | **PASS** |
| S2 | No rate limiting anywhere (API4); unauthenticated floods reached JWT verification | **FAIL** | two-stage limiter, `429` with `Retry-After`, per-IP before auth, per-user after ([ADR-0013](../adr/0013-api-hardening-and-observability.md)) | **PASS** (9 tests) |
| S3 | Out-of-range coordinates were accepted by the database (geography cast coerces) | **FAIL** | `tg_point()` validation | **PASS** |
| S4 | **Backups contained `.env`** (DB/MinIO root passwords and the backup passphrase) inside the source snapshot | **FAIL** (found while documenting backups) | snapshot excludes `.env`, `*.pem`, `*.key`; verified by inspecting the real archives | **PASS** (the *first* recovery point, taken before the fix, still contains `.env` inside an encrypted archive) |
| S5 | nginx **error log wrote full presigned URLs incl. signatures**; the gateway also resolved MinIO once and returned 502 forever after a MinIO restart | **FAIL** (both found and fixed in the pass *before* this review's baseline snapshot — the baseline already contains the fix) | error level `crit`, access log without query strings, resolver with 10 s re-resolution. **This review verified the fix and added the regression checks to `infra:verify`**: MinIO is recreated (new IP) and the gateway must follow without a restart; no signature may appear in the gateway log | **PASS** |
| S6 | Container images: **19 fixable HIGH/CRITICAL** vulnerabilities in the API image (bundled npm CLI, Debian libs), 6 critical + 30 high in the nginx gateway, 1 + 32 in PostgreSQL | **FAIL** | npm/corepack removed from the runtime image, OS updates applied, nginx 1.31.7, Postgres rebuilt with updates; rescanned: API 1 (accepted), gateway **0**, PostgreSQL 25 HIGH + 1 CRITICAL all from the base image's `gosu` binary (Go stdlib) | **WARNING** ([container-security](../devops/container-security.md)) |
| S7 | Dependency advisories: 6 high (`minio` chain, `effect`/Prisma CLI) | **WARNING** | `effect` forced to the patched 3.22.5; `minio` chain has no compatible fix (latest release; "fix" = downgrade) → time-boxed, reasoned exception enforced by `audit-gate` | **WARNING** |
| S8 | No `Cache-Control` on API responses carrying personal data | WARNING | `no-store` on all API responses | **PASS** |
| S9 | Verified evidence and report rows could be altered/deleted by any role that can write them | WARNING | immutability/hard-delete triggers (superuser-only opt-out) | **PASS** |
| S10 | Swagger UI enabled by default even in production | WARNING | off by default when `NODE_ENV=production` | **PASS** |
| S11 | No Keycloak security event log | WARNING | login/failure/refresh/revocation/account events on, 30 days | **PASS** (`infra:verify`) |
| S12 | Containers without memory/pid limits or capability drops | WARNING | limits on 5 services, `cap_drop: ALL` on api, MinIO, gateway; stack verified healthy and e2e passes | **PASS** |
| S13 | Unlimited unauthenticated JSON body size (Express default 100 kB, implicit) | WARNING | explicit `REQUEST_BODY_LIMIT`, `413` in the envelope | **PASS** |
| S14 | A custom rate-limit dependency (`@nestjs/throttler`) was evaluated and rejected: CommonJS build cannot load NestJS 12's ESM packages | – | own implementation with tests | – |
| S15 | The API **runtime image shipped the whole test toolchain** (jest, @babel, @swc …: 412 top-level packages, 717 MB): `npm prune`/`npm ci --omit=dev` do not remove packages the monorepo lockfile marks `devOptional` — found by inspecting the final image, not by any scanner | **FAIL** (unnecessary attack surface and scanner noise) | `prod-deps` Dockerfile stage with a lockfile re-resolved for the API workspace only (versions unchanged: 0 differences in 1 007 packages) | **PASS** (268 top-level modules, no test tooling; `infra:verify` 70/70 and `e2e:report` 31/31 on the new image) |
| S16 | The time-boxed Trivy exception (`.trivyignore.yaml`) used a path that does not exist in the image (`node_modules/…` instead of `app/node_modules/…`), so CI would have failed on an *accepted* finding | **FAIL** (CI config) | path corrected; verified locally with `--exit-code 1` (with the ignore file exit 0, without it the finding is reported) | **PASS** locally; CI run itself **NOT VERIFIED** |
| S17 | The **running Keycloak image was a stale build of the tag `26.8.2`**: upstream rebuilt the tag on 2026-11-19 and the old build carried 5 more fixable OpenJDK findings (1 critical, 4 high) — found by re-scanning the final images; `infra:rebuild` refreshed only the images we build ◆ | **FAIL** (known-vulnerable runtime in the identity provider) | tag pulled again, stack recreated, `infra:verify`, integration, Google wiring and e2e repeated; `infra:rebuild` now pulls Keycloak and MinIO | **WARNING** (4 high remain upstream: RHEL `sqlite-libs` ×3, `guava`; moving tags still need digest pinning) |

## 2. OWASP API Security Top 10 (2023)

| Risk | Controls in place | Evidence | Class |
|---|---|---|---|
| **API1 Broken object-level authorization** | every object operation resolves ownership/visibility; non-owners get 404 (no existence oracle); child objects only reachable through their own parent | IDOR matrix over all 15 object operations, cross-report id confusion, list isolation (`security.int-spec`) | **PASS** |
| **API2 Broken authentication** | OIDC code flow + PKCE S256, public client without secret, JWKS signature, `alg` allow-list, `iss`/`aud`/`exp`/`typ`/`sub`, 5-min access tokens, refresh rotation (tested) with reuse detection, brute-force lockout and password policy (configured, not exercised) | `auth.int-spec`, `token-verifier.service.spec` (incl. `alg=none`, HS256 confusion), `auth-keycloak.int-spec` against real Keycloak | **PASS**; MFA absent → **WARNING**; lockout and reuse-revocation behaviour **NOT VERIFIED** |
| **API3 Broken object property level authorization** | `forbidNonWhitelisted`: clients cannot send `reporterId`, `status`, `roles`, `trackingCode`, `id`, `submittedAt`; responses are explicit DTOs | mass-assignment tests (7 properties) | **PASS** |
| **API4 Unrestricted resource consumption** | rate limits (IP, user, write), 100 kB JSON limit, 500 MB evidence limit, ≤ 20 upload attempts per evidence, staging expiry, pool and statement timeouts, container limits | `rate-limit.int-spec`, `infra:verify`, upload tests | **PASS**; per-IP limits are process-local → **WARNING** at >1 replica |
| **API5 Broken function-level authorization** | global default-deny guard; `@Roles` per operation; reviewer-only transitions in one policy table; reviewers cannot create/upload/see drafts | OpenAPI-derived test: every operation without a token → 401; role-boundary tests | **PASS** |
| **API6 Unrestricted access to sensitive business flows** | idempotent create/submit; duplicate-file check; upload-attempt cap; submitted reports immutable | business-flow tests; **no CAPTCHA/e-ID/phone verification, no abuse scoring** for mass or malicious reporting | **WARNING** |
| **API7 Server-side request forgery** | the API makes outbound calls only to configured internal hosts (Keycloak JWKS, MinIO); no user-supplied URLs are fetched; no reverse geocoding | code review | **PASS** |
| **API8 Security misconfiguration** | helmet headers, `no-store`, no `x-powered-by`, CORS off unless configured, Swagger off in production, errors without internals, non-root read-only containers, secrets only via environment | header/CORS/error-body tests, `infra:verify` | **PASS**; dev realm settings (HTTP, `exp://*`, test users, dev CLI client) → **WARNING** until production hardening ([authentication](authentication.md) checklist) |
| **API9 Improper inventory management** | OpenAPI is generated and compared with the committed snapshot; `api-inventory` generated; one API version | `docs-consistency.int-spec`, `docs:check` | **PASS** |
| **API10 Unsafe consumption of APIs** | tokens/JWKS from Keycloak are verified, never trusted blindly; S3 responses come from our own MinIO; the ISO timestamps/coordinates sent by devices are validated | – | **PASS** |

## 3. OWASP ASVS (by family)

| Family | State | Notes |
|---|---|---|
| V1 Architecture, threat modelling | **PASS/WARNING** | [threat-model](threat-model.md) written in this review; trust boundaries explicit; no formal security requirements sign-off |
| V2 Authentication | **PASS** | no passwords handled by the platform (Keycloak); MFA for reviewer/admin **WARNING**; e-mail verification off in dev **WARNING** |
| V3 Session management | **PASS** | stateless bearer tokens, refresh rotation and logout tested against real Keycloak, session restoration tested; access tokens remain valid ≤ 5 min after logout (documented) |
| V4 Access control | **PASS** | role + ownership, deny by default, tested end to end |
| V5 Validation, sanitisation | **PASS** | DTO whitelist, UUID params, injection corpus, parameterised SQL only (`$queryRaw` tagged templates), file-name sanitising |
| V6 Cryptography | **PASS/WARNING** | TLS not used locally (**WARNING**); SHA-256 for integrity; AES-256 + PBKDF2 for backups; no custom cryptography; no encryption at rest of objects (**WARNING**, [evidence-architecture](../media/evidence-architecture.md)) |
| V7 Error handling and logging | **PASS** | uniform envelope, redaction, correlation + trace ids, audit trail; log integrity (immutability of the log *stream*) depends on the deployment (**NOT VERIFIED**) |
| V8 Data protection | **WARNING** | personal data inventory, retention proposals and data-subject procedures exist on paper only ([privacy-review](privacy-review.md)) |
| V9 Communications | **WARNING** | internal network isolation and a hardened gateway are in place; **TLS everywhere is a deployment task** |
| V10 Malicious code | **WARNING** | no malware scanning of uploads; dependency and image scanning executed; SBOM generated |
| V11 Business logic | **PASS/WARNING** | state machine in one table; AI never decides ([ADR-0005](../adr/0005-ai-advisory-human-decision.md)); abuse scoring absent |
| V12 Files and resources | **PASS/WARNING** | type check by content, size limits, staging, separate originals/derivatives; malware scan and deep media validation absent ([upload-security](../media/upload-security.md)) |
| V13 API | **PASS** | versioned, schema-validated, rate-limited, documented |
| V14 Configuration | **PASS/WARNING** | pinned dependency versions, lockfile, secret scan, image scan; images not pinned by digest (**WARNING**) |

## 4. Authentication and authorization — verification table

| Item | Evidence | Class |
|---|---|---|
| Authorization Code + **PKCE S256**, public client, no secret in the app | realm: `trafik-gozu-mobile` public, `pkce.code.challenge.method = S256`, direct grants off; real-Keycloak test: wrong verifier → `invalid_grant` | **PASS** |
| JWT signature (JWKS), issuer, audience, expiry, `typ`, `sub` | `TokenVerifierService`; tests for wrong issuer/audience, untrusted key, unknown `kid`, `alg=none`, HS256 confusion, tampered payload, ID/refresh token as bearer, expired (±30 s tolerance) | **PASS** |
| Refresh token security | rotation on (**tested:** the old refresh token is rejected after use), reuse detection configured (`refreshTokenMaxReuse 0`, `revokeRefreshToken` — session revocation on reuse was **not exercised**), refresh token only in the OS keystore (`WHEN_UNLOCKED_THIS_DEVICE_ONLY`), access token only in memory | **PASS** (rotation, storage) / reuse-triggered revocation **NOT VERIFIED** |
| Logout and revocation | logout endpoint ends the session → refresh afterwards `invalid_grant` (real Keycloak); local wipe also when offline (mobile test) | **PASS**; access token valid until expiry (≤ 5 min), no introspection |
| Session restoration | mobile tests through the real route tree | **PASS** |
| Token lifetime vs. session length | access 5 min ✓; SSO idle **30 days**, SSO max **90 days** | **WARNING** (long for a citizen app handling locations; consider 7–14 days idle for reviewers/admin) |
| Google identity provider | wiring verified against a temporary client (login page, redirect to `accounts.google.com` with the right client id/scopes); **a real Google sign-in was never performed** (no credentials) | **PASS** (wiring) / **NOT VERIFIED** (end to end) |
| Roles CITIZEN / REVIEWER / ADMIN | role from the **current token**; the `role` column is informational (tested: setting it to ADMIN grants nothing) | **PASS** |
| Backend identity mapping | users are keyed by Keycloak `sub`; just-in-time provisioning; e-mail collision → 409; legacy rows claimable only with a verified e-mail; deactivated users 403 | **PASS** |
| Resource ownership / IDOR / privilege escalation | see API1/API5 above | **PASS** |
| Client-supplied identity never trusted | body/query/header claims (`reporterId`, `X-User-Id`, `X-Roles`…) ignored or rejected; reports belong to the token's user | **PASS** |
| Keycloak admin hardening | default admin bootstrap credentials from `.env`; `start-dev` mode; HTTP; `registrationAllowed` on, `verifyEmail` off, `exp://*` redirect, dev CLI client with password grant, 3 test users | **WARNING** (development realm; production checklist) |
| Brute force | lockout after 5 failures (Keycloak configuration; **not exercised by a test**); login events recorded (`infra:verify` checks the events setting) | **PASS** (configuration) / behaviour **NOT VERIFIED** |

## 5. Secrets, TLS, headers

| Area | State |
|---|---|
| Secret management | secrets only in `.env` (git-ignored) / environment; `check:secrets` (308 files, 0 findings) incl. a rule for non-placeholder values in example files; `ci-env.sh` generates throw-away CI secrets; the API container holds no root credentials; **no secret manager integration** (Vault/KMS) → **WARNING** |
| TLS | none locally; the gateway and Keycloak publish plain HTTP on loopback. Required at the ingress/gateway for any shared deployment (**WARNING**) |
| HTTP headers | helmet defaults + CSP (relaxed only for Swagger), HSTS, `nosniff`, `Referrer-Policy: no-referrer`, frame options, `Cache-Control: no-store` — asserted on success **and** error responses |
| CORS | disabled unless `CORS_ORIGINS` is set (mobile apps do not need it) — tested: foreign origins get no allow header |
| Dependency scanning | `npm audit` gate with time-boxed exceptions (executed: 3 accepted high, 0 unaccepted); image scans with Trivy (executed) |
| SBOM | `npm run sbom` (CycloneDX, 1 664 components); image SBOMs in CI. Licence note: `sharp`'s prebuilt libvips binaries are **LGPL-3.0-or-later** (dynamic linking) — distribution of the image carries notice/source obligations → **WARNING** |
| Audit log integrity | append-only (triggers + privileges); **not tamper-evident** (hash chain recommended) → **WARNING** ([schema-review](../database/schema-review.md) §5) |
| Backup security | AES-256/PBKDF2, checksum verification, secrets excluded, restore rehearsed; scheduling and key escrow are organisational → **WARNING** |

## 6. Remaining risks (ranked)

1. **No TLS** outside localhost — presigned URLs, tokens and media cross the network in clear text until the ingress is configured. *Blocking for any non-local deployment.*
2. **Authenticity of evidence and location is not verifiable** (device-controlled). Mitigated by labelling and human review; stronger provenance is a product decision ([evidence-architecture](../media/evidence-architecture.md) §4).
3. **No malware scanning**; reviewers open untrusted files.
4. **Abuse of the reporting flow** (mass or malicious reports, harassment): rate limits only; no identity assurance beyond Keycloak accounts.
5. **Audit log is not tamper-evident**; owner/superuser can rewrite history.
6. Long SSO sessions; MFA absent for privileged roles.
7. Accepted dependency advisories (`minio` chain) and base-image `gosu`; upstream Keycloak findings (4 high).
8. Process-local rate limiting and in-memory state when scaling out.
