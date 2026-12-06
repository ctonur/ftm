# Pre-Phase-7 security report — executed results

Date: 2026-12-02 · Basis: OWASP API Security Top 10 (2023), OWASP ASVS (control families), STRIDE ([threat-model](../security/threat-model.md)), KVKK/GDPR ([privacy-review](../security/privacy-review.md)).
Detailed analysis: [security-review](../security/security-review.md). Test counts and logs: [test report](pre-phase-7-test-report.md). Overall verdict: [review](pre-phase-7-review.md).
Classes: **PASS** (verified by a test, scan or live query run in this review) · **WARNING** · **FAIL** · **NOT VERIFIED**.

**Limits of this report:** the tests were written and run by the same party that made the changes; there was **no independent penetration test, fuzzing campaign or code audit**, and no test was run against a deployment with TLS or against real devices. A PASS means "the specified behaviour was checked", not "cannot be attacked".

## 1. Result in one table

| Area | Result |
|---|---|
| Critical/high security **failures found** | 17 (S1–S17), **all fixed and re-verified** — details §4 |
| Security failures **still open** | **0** in the controls built so far. **1 compliance FAIL** (P1: no privacy notice/consent, legal basis undecided) — launch blocker, not a code defect |
| Authentication, authorization (IDOR, privilege escalation, mass assignment) | **PASS** — 28 + 12 + 15 + 47 automated tests, §2 |
| Rate limiting / resource exhaustion | **PASS** (9 + 6 tests) with process-local counters → WARNING at more than one replica |
| Dependencies | `npm audit`: 0 critical, **3 high — accepted, reasoned, expiring 2027-03-01**, 21 moderate |
| Images (Trivy, fixable HIGH/CRITICAL) | API 0 unaccepted · gateway 0 · PostgreSQL 0 outside the base image's `gosu` · MinIO 0 · **Keycloak 4 (upstream)** |
| Secrets | 308 files scanned, 0 findings; no secret in backups (new); API container holds no root credentials |
| Not tested | TLS, real devices, real Google sign-in, malware handling, penetration test — §6 |

## 2. Security test report (executed)

### 2.1 Authentication (API2, ASVS V2/V3)

| Test group | Tests | Result |
|---|---|---|
| API bearer validation: valid token accepted; expired → `TOKEN_EXPIRED`; wrong issuer, wrong audience, tampered signature, ID token used as access token, malformed `Authorization` headers → 401 without leaking internals; just-in-time provisioning by `sub` (concurrent first requests → one row); e-mail takeover by another subject → 409; legacy rows linked only with a verified e-mail; deactivated users refused; token without application role → 403; roles from the current token, not the DB column | `auth.int-spec` 28 | **PASS** |
| Token-verifier unit tests: signature/JWKS, `alg=none`, HS256 key confusion, unknown `kid`, wrong `typ`, `nbf`/`exp` with ±30 s tolerance, missing `sub`/claims | `token-verifier.service.spec` 15 | **PASS** |
| Real Keycloak (browserless Authorization Code + **PKCE S256**): discovery, successful login and API access, invalid credentials issue no code, **PKCE is mandatory and bound to the verifier**, the mobile client has no secret and cannot use the password grant, only registered redirect URIs are accepted, **refresh rotates and the old refresh token is rejected**, logout ends the session (refresh fails), reviewer/citizen role separation with real tokens, ID token not accepted as access token, registration form, Google configuration matches the environment | `auth-keycloak.int-spec` 12 | **PASS** |
| Mobile: refresh token only in the OS keystore, access token only in memory, session restore, logout wipes locally even when offline | `auth-session.test` 15 | **PASS** |
| Realm settings that are configured but **not exercised by a test**: refresh-token reuse → session revocation (`revokeRefreshToken`, `refreshTokenMaxReuse 0`), brute-force lockout after 5 failures, password policy | realm file and live configuration read; `infra:verify` confirms the realm, JWKS and the events setting | **PASS (configuration)** / behaviour **NOT VERIFIED** |
| Google identity provider: login page offers Google, `kc_idp_hint=google` redirects to `accounts.google.com` with the configured client id and scopes | `auth:verify-google` 8 | **PASS (wiring)** — a real Google sign-in was **never performed → NOT VERIFIED** |
| MFA, e-mail verification, SSO lifetime (idle 30 d / max 90 d) | configuration read | **WARNING** |

### 2.2 Authorization, IDOR, privilege escalation (API1, API3, API5)

`security.int-spec` — 47 tests, all passing:

| Group | Tests | What is proven |
|---|---|---|
| Every operation requires authentication | 1 | the list of operations is **derived from the OpenAPI document**, not hand-written: each one without a token → 401 |
| **Object-level authorization (IDOR)** | 18 | another citizen gets **404 for each of 15 object operations** (report get/patch/delete/submit, evidence list/item/download/thumbnail/add/remove, upload authorize/state/complete/abort, proxy upload); "not yours" and "does not exist" are indistinguishable (no id probing); cross-report id confusion (own report id + victim's evidence id) → 404; list contains only own reports; `reporterId` filter → 403 |
| Role boundaries and privilege escalation | 5 | reviewers/admins cannot create or upload and cannot see drafts; a citizen cannot perform reviewer transitions; a `role` column set to ADMIN in the database grants nothing (roles come from the token); client-supplied `X-User-Id`/`X-Roles`/`reporterId` ignored or rejected |
| Mass assignment | `api.int-spec` (unknown properties rejected) + the identity test above | `reporterId`, `status`, `roles`, `trackingCode`, `id`, `submittedAt` and other unknown properties → 400 |
| Injection and unsafe input | 15 | SQL metacharacters in query parameters (`status`, `sortBy`, `sortOrder`, `category`, `page`, `pageSize`) → 400, never 500; SQL metacharacters in free text stored literally and the schema survives; prototype-pollution bodies rejected; path parameters must be UUIDs; unknown content types rejected; oversized JSON → 413 |
| HTTP hardening | 3 | helmet headers, `Cache-Control: no-store`, no `x-powered-by`, no CORS allow header for foreign origins — on success **and** error responses; error bodies contain no stack, SQL, path or library name |
| Evidence access | 2 | another user cannot complete, abort or even see the state of the victim's upload; the audit trail records evidence downloads with the actor and **never the URL** |
| Business-flow abuse | 3 | a submitted report is immutable for its owner; the same `Idempotency-Key` from two users never exposes or merges reports; upload authorization cannot be farmed (attempt cap) |

### 2.3 Resource consumption and abuse (API4, API6)

`rate-limit.int-spec` 9 (per-IP budget before authentication 4; per-user budget 5), `rate-limit.spec` 6, `infra:verify` limits: 429 with `Retry-After`; health and metrics never limited; 100 kB JSON limit → 413 in the envelope; container memory/PID/CPU limits applied. **WARNING:** counters are per process; the gateway has no per-IP limit; no CAPTCHA, identity assurance or abuse scoring for malicious mass reporting.

### 2.4 Data layer (API3 at the database, ASVS V5/V8)

`database-hardening.int-spec` 20 (run as the runtime role): 7 privilege tests (cannot create tables/roles, cannot modify audit or history, cannot hard-delete reports, cannot disable triggers or set the opt-out), 5 tamper-protection tests (verified evidence fingerprint immutable "even for a role that may write the table", no hard delete), 4 constraint tests, UUIDv7 (existing ids unchanged), migration on legacy data. `infra:verify` repeats the privilege checks against the live database (9 checks).

### 2.5 Media and storage (API10, ASVS V12)

`media-upload.int-spec` 39 + unit 33 + e2e (another object, forged signature, wrong method, listing and API credentials at the gateway are in `media-upload.int-spec` and `infra:verify`): tampered bytes, truncated upload, replaced staging object, wrong declared hash/size/type, executable renamed `.jpg`, forged signature, other object, wrong method, bucket listing, API credentials presented to the gateway → all refused (403/422/409 as designed); originals byte-identical; thumbnails without EXIF; expired URLs → 403 (3 tests). **Not covered:** malware, polyglot files, decompression bombs, extremely large media (WARNING / NOT VERIFIED).

### 2.6 Observability without leakage (API8, ASVS V7)

`observability.int-spec` 8: metrics contain no UUID, `sub` or e-mail; unmatched routes collapse into one label; every response carries correlation and trace ids. `infra:verify`: gateway log contains no presigned signature or credential (checked after real traffic).

## 3. Scan results

| Scan | Date | Result |
|---|---|---|
| `npm audit` gate | 2026-12-02 | 0 critical / 3 high (accepted) / 21 moderate (dev tooling and transitive) |
| Trivy — API image | 2026-12-02 | with the time-boxed exception file: exit 0; without it 1 high (`decode-uri-component`); 0 critical fixable |
| Trivy — gateway (nginx 1.31.7) | 2026-12-02 | 0 fixable HIGH/CRITICAL |
| Trivy — PostgreSQL (own build) | 2026-12-02 | 0 fixable (OS packages); the base image's `gosu` binary (Go stdlib) carries 26 — very low reachability, accepted and documented |
| Trivy — MinIO | 2026-12-02 | 0 |
| Trivy — Keycloak 26.8.2 | 2026-12-02 | stale local build: **9** (JDK 1 critical + 4 high, `sqlite-libs` ×3, `guava`) → rebuilt upstream tag pulled: **4 high** remain (upstream) |
| Secret scan | 2026-12-02 | 308 files, 0 findings (rule set also negative-tested with planted secrets in an earlier phase) |
| SBOM | 2026-12-02 | CycloneDX 1.5, 1 664 components; LGPL-3.0 libvips (via `sharp`) needs a notice/source offer when the image is distributed |

## 4. Findings fixed during the review (initial FAIL/WARNING → now)

| # | Finding | Now |
|---|---|---|
| S1 | API ran as the PostgreSQL superuser/owner | **PASS** — runtime role `tg_api` |
| S2 | No rate limiting | **PASS** |
| S3 | Out-of-range coordinates accepted (geography cast coerces) | **PASS** — `tg_point()` |
| S4 | Backups contained `.env` | **PASS** (first recovery point still has it, encrypted) |
| S5 | Gateway logged presigned signatures; 502 after MinIO restart (fixed before this review's baseline; **regression checks added**) | **PASS** |
| S6 | 19 / 36 / 33 fixable HIGH/CRITICAL in API / gateway / PostgreSQL images | WARNING (residuals named) |
| S7 | Vulnerable dependencies (`effect` fixed by override; `minio` chain accepted) | WARNING |
| S8–S13 | `no-store`; evidence/history tamper protection; Swagger off in production; Keycloak events; container limits and capability drops; body limit | **PASS** |
| S15 | API image contained the test toolchain (found at the end by inspecting the image) | **PASS** |
| S16 | Trivy exception path did not match the image | **PASS** |
| S17 | Keycloak ran a stale build of its tag (5 more fixable JDK findings) | WARNING (4 upstream remain) |

## 5. Open risks (ranked) and what each needs

| # | Risk | Likelihood / impact (judgement) | Class | Needed |
|---|---|---|---|---|
| 1 | **No TLS** outside localhost; Keycloak in `start-dev` with HTTP and dev-realm leftovers (test users, `exp://*`, dev CLI client) | high / high for any non-local use | WARNING — **blocking for deployment** | ingress with TLS + HSTS, production Keycloak and realm, [production checklist](../security/authentication.md#production-checklist) |
| 2 | **P1: no privacy notice, consent or decided legal basis**; no DPIA; consent switches not persisted | certain / high (legal) | **FAIL** — blocking for a pilot | controller + DPO + counsel; DPIA before real citizens |
| 3 | **Evidence and GPS authenticity cannot be established by hashing** — a modified app can hash a fabricated photo and report a false position | medium / high (trust in the process) | WARNING | labelled as claims everywhere; reviewer judgement; product decision on attestation/corroboration |
| 4 | **No malware scanning**, shallow media validation; reviewers open untrusted files | medium / medium | WARNING | ClamAV worker (designed, [ADR-0014](../adr/0014-media-processing-and-storage-integrity.md)), reviewer tooling that never executes uploads |
| 5 | **Audit trail not tamper-evident; no Object Lock / encryption at rest**; owner credentials can destroy or rewrite data | low / high | WARNING | hash-chained audit with external anchor; new Object-Lock bucket after the erasure-vs-retention decision; KMS |
| 6 | **Abuse** of reporting (harassment, mass reports): rate limits only | medium / medium | WARNING | identity assurance, abuse scoring, need-to-know scoping for reviewers |
| 7 | Reviewer/admin: no MFA, long SSO sessions, no per-case assignment or access alerting | medium / high | WARNING | MFA, shorter sessions for privileged roles |
| 8 | Accepted advisories: `minio` chain (3 high, expire 2027-03-01), `gosu` in the PostgreSQL base, Keycloak 4 high, unfixable Debian items; moving image tags (not pinned by digest) | low / medium | WARNING | rebuild cadence (`infra:rebuild`), digest pinning, registry mirror |
| 9 | Process-local rate limits; `TRUST_PROXY_HOPS` must match the real proxy count or limits and audit IPs are wrong | medium (at scale) / low | WARNING | shared limiter or ingress limits |
| 10 | Presigned URLs are bearer credentials for 5–15 minutes | low / low | WARNING (accepted) | keep TTLs short; never log URLs (verified) |

## 6. Not tested (NOT VERIFIED)

TLS and certificate handling · behaviour on real devices (including root/jailbreak, mock-location apps) · a real Google sign-in · malware, polyglot and decompression-bomb files · penetration test / fuzzing / DAST · denial-of-service at scale · Keycloak production mode · CI workflow on a runner · WORM deletion refusal (the experiment's cleanup was blocked by the sandbox and not retried by another route) · privacy procedures (erasure, export) — written but not executed.

## 7. Statements that must not be made about this system

* "A SHA-256 proves a photo is authentic." — it proves the bytes are unchanged **since the server received them**.
* "The location is verified." — it is the device's claim; the mock-location flag is advisory and Android-only.
* "The platform is KVKK/GDPR compliant." — the technical measures exist; the notice, legal basis, retention automation and DPIA do not.
* "The audit log cannot be altered." — it cannot be altered by the application role; an owner/superuser can.
* "AI decides/forwards reports." — there is no AI service; when it exists it only advises ([ADR-0005](../adr/0005-ai-advisory-human-decision.md)).
