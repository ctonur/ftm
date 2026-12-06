# CI/CD

Pipeline: [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) · routine updates: [`.github/dependabot.yml`](../../.github/dependabot.yml) · Review date: 2026-12-02.

**Honest status:** the repository had **no CI at all** before this review. The workflow was written to run exactly the commands used locally; its YAML was validated (and a real syntax error caught that way),
but **it has not been executed on a CI runner** (no runner access here) → the *workflow* is **NOT VERIFIED**. Every command in it **was executed locally** (results in [pre-phase-7-test-report](../reviews/pre-phase-7-test-report.md)).

## 1. Jobs

| Job | Steps (each is a local command too) | Fails the build when |
|---|---|---|
| **static** | `npm ci` → `npm run lint` (ESLint 10 + typescript-eslint, `--max-warnings=0`) → `npm run typecheck` (all workspaces, test files included) → `npm run check:secrets` → `npm run audit:gate` → `npm run docs:check` → `npm run sbom` (artifact) | any lint warning, type error, secret finding, **unaccepted high/critical advisory or an expired exception**, broken doc link/anchor, missing required document, stale API inventory |
| **unit** | `npm test` (API unit + architecture guard + mobile Jest) · `expo export` for iOS and Android | a failing test, or a bundle that does not build |
| **integration** | throw-away credentials (`scripts/ci-env.sh`) → `compose up --build` (PostgreSQL/PostGIS, MinIO, Keycloak, gateway, API) → `test:api:integration` (real DB as the **least-privilege role**, real MinIO, gateway, Keycloak) → `e2e:report` → `backup:verify` (backup → restore into a throw-away DB) → `migration:rollback-check` → `infra:verify` (recreates the stack without host ports) | any failing test or check; logs are printed on failure |
| **containers** | build API, gateway, PostgreSQL images → Trivy **config** scan (Dockerfile/Compose) → Trivy image scans (API, gateway, PostgreSQL: fixable HIGH/CRITICAL fail; Keycloak report-only) → image SBOMs (artifact) | a new fixable HIGH/CRITICAL in an image we build, a misconfiguration |

Properties: `permissions: contents: read`; no repository secret is needed (the stack runs on generated credentials); `concurrency` cancels superseded runs; npm cache; per-job timeouts; artifacts kept 30 days.

## 2. Gates and their escape hatches (all expire)

| Gate | Exception file | Rule |
|---|---|---|
| npm advisories | `docs/security/audit-exceptions.json` | each entry names package, reasoning, reachability, mitigation, owner and a `reviewBy` date; **the gate fails after that date** and also reports exceptions that are no longer needed. Tested: with all dates set to 2020 the gate failed for all three entries |
| Trivy (API image) | `.trivyignore.yaml` | the same CVE with the same expiry (`expired_at`) |
| Trivy (PostgreSQL image) | `skip-files: usr/local/bin/gosu` in the workflow | documented in [container-security](container-security.md); remove when the base image ships a fixed `gosu` |

## 3. Local equivalents and measured durations (this machine, Apple Silicon, Podman)

| Command | What | Typical time |
|---|---|---|
| `npm ci` | clean install (1 553 packages) | 42 s |
| `npm run lint` | ESLint over 175 source files, type-aware rules for `services/api/src`, 0 warnings allowed | 4–16 s (cache-dependent) |
| `npm run typecheck` | 5 workspaces + test sources | 16 s |
| `npm test` | API unit (11 suites, 134 tests) + mobile (10 suites, 155 tests) | 21 s |
| `npm run test:api:integration` | 15 suites, 311 tests, real PostGIS/Keycloak/MinIO/gateway (50 s wall time incl. setup; 89 % statement coverage with `--coverage`) | 36–50 s |
| `npm run e2e:report` | PKCE login → upload → verify → review (31 checks) | 1–2 s |
| `npm run infra:verify` | rebuild, 70 checks, MinIO recreation, restart persistence | 2 min |
| `npm run backup:verify` | backup + restore into a throw-away DB (15 checks, 57 MB) | 14 s |
| `npm run audit:gate`, `docs:check`, `sbom` | – | 5 s, < 1 s, a few seconds |

Measured on 2026-12-02 (Apple Silicon, Podman). Runner times will differ.

## 4. Recommended repository settings (not enforceable from the repository)

Protect `main` (required checks: static, unit, integration, containers; at least one review; no force-push); require signed commits if the organisation uses them; restrict who can edit `.github/workflows` and the exception files (**CODEOWNERS** on `docs/security/audit-exceptions.json`, `.trivyignore.yaml`, `infrastructure/`);
pin third-party actions by commit SHA once a registry policy exists (they are pinned by tag now: **WARNING**); enable secret scanning/push protection and Dependabot alerts at the platform level; add a scheduled (weekly) run of the whole pipeline so new CVEs surface without a code change.

## 5. Not covered yet

| Gap | Class |
|---|---|
| Workflow never executed on a runner | **NOT VERIFIED** |
| Deployment/release automation (versioned images pushed to a registry, signed, promoted) | **WARNING** — intentionally out of scope (no deployment target) |
| Mobile builds for stores (EAS), on-device/emulator end-to-end tests | **WARNING** |
| SAST/CodeQL, DAST, licence policy check | **WARNING** (ESLint + type-aware rules + injection tests exist; no CodeQL) |
| `gitleaks` in addition to `check:secrets` (history scanning; there is no git history yet) | **WARNING** |
| Mutation/coverage thresholds (coverage is measured, not enforced) | **WARNING** |
