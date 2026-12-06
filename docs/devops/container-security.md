# Container security

Review date: 2026-12-02 · Files: `infrastructure/docker/docker-compose.yml`, `services/api/Dockerfile`, `infrastructure/docker/{postgres,storage-gateway}/Dockerfile` · Verified by: `npm run infra:verify`, Trivy scans (below), a live `podman inspect` of every limit.
Classes: **PASS** · **WARNING** · **FAIL** · **NOT VERIFIED**.

## 1. Hardening matrix (as deployed by Compose)

| Service | Image | Non-root | Read-only FS | `no-new-privileges` | `cap_drop: ALL` | Memory / PIDs / CPUs | Restart | Health check | Networks | Host port |
|---|---|---|---|---|---|---|---|---|---|---|
| postgres | own build on `postgres:17-bookworm` + PostGIS | image drops to `postgres` | no (data volume) | yes | no | 1 GiB / 256 / 2 | unless-stopped | yes (+PostGIS) | internal | none |
| minio | Chainguard minio | uid 65532 | no (data volume) | yes | **yes** | 1 GiB / 256 / 2 | unless-stopped | yes | internal | none |
| storage-gateway | own build on `nginx-unprivileged:1.31.7-alpine` + `apk upgrade` | uid 101 | **yes** | yes | **yes** | 128 MiB / 64 / 1 | unless-stopped | yes | internal + edge | 127.0.0.1:9100 |
| keycloak | `quay.io/keycloak/keycloak:26.8.2` | image user | no | yes | no | 1.5 GiB / 512 / 2 | unless-stopped | yes | internal + edge | 127.0.0.1:8180 |
| api | own multi-stage build, Node 22 | uid 1000 (`node`) | **yes** (tmpfs `/tmp`) | yes | **yes** | 1 GiB / 256 / 2 | unless-stopped | yes (readiness) | internal | none (dev-ports: 127.0.0.1:8080) |
| one-shot jobs (`minio-init`, `keycloak-db-init`, `keycloak-config`, `api-migrate`, `db-roles`) | same images | – | – | yes | – | – | no | – | internal | none |

Limits were chosen from measured idle use (Keycloak ≈ 540–640 MB, API ≈ 200 MB, MinIO ≈ 100–310 MB, PostgreSQL ≈ 55–100 MB, gateway ≈ 7 MB) with headroom; all stacks pass `infra:verify`, the integration suite and the end-to-end run under them. The host runs Podman **rootless**; the same Compose file works with Docker.
Persistent state is only in the named volumes `tg_postgres_data` and `tg_minio_data` (data survives `down`/`up` — checked by `infra:verify`). `tg_internal` is a Compose `internal` network (no outbound internet, verified by probes from postgres and api); only Keycloak (Google brokering) and the gateway (to publish its port) also join `tg_edge`.

**Not done (WARNING):** `read_only` for postgres/keycloak (both need writable paths; would need tmpfs mappings tested per version); `cap_drop: ALL` for postgres/keycloak (needs a tested `cap_add` list); seccomp/AppArmor profiles beyond the runtime default; images **pinned by digest**; image signing (cosign) and provenance attestation.

## 2. Image vulnerability scans (Trivy, executed 2026-12-02; severity HIGH/CRITICAL, fixable only unless stated)

| Image | Before | Action | After |
|---|---|---|---|
| **api** (`trafik-gozu/api`, Node 22 on Debian 12) | 1 critical + 18 high: `cross-spawn`, `brace-expansion` ×5, `picomatch`, `pacote` ×2, `sigstore`, `ip-address` (all in the **bundled npm CLI**), `effect`, `decode-uri-component`, Debian `libpam` ×4, `libzstd1`, `zlib1g` | `npm`, `npx`, `corepack` **removed** from the runtime image (nothing needs them: migrations call `prisma` directly); `apt-get upgrade`; `effect` forced to 3.22.5; **production-only dependency tree** (see below) | **1 high**: `decode-uri-component` (accepted, `minio` chain, `.trivyignore.yaml` expires 2027-03-01). Unfixable (distribution won't fix): `zlib` CVE-2023-45853 (`minizip`, not part of the library the runtime uses) |
| **storage-gateway** (nginx 1.30.4-alpine as published) | 6 critical + 30 high: `nginx`, `libxml2`, `libexpat`, `openssl`, `curl`, `musl`, … | own Dockerfile with `apk upgrade`; nginx **1.31.7** (mainline; the stable-line fixes were not yet in Alpine's repository) | **0** |
| **postgres** (own build) | 1 critical + 32 high: Debian `libpam`, `libzstd`, `zlib1g` and `gosu`'s Go stdlib | rebuilt with `--pull` and `apt-get upgrade` | OS packages **0**; **26** remain, all in the `gosu` binary shipped by the base image (built with Go 1.24.6). `gosu` only drops privileges at container start and uses no network/TLS code, so reachability is very low; accepted (CI scan skips `usr/local/bin/gosu`); a rebuild with `--pull` picks up a fixed `gosu` as soon as the upstream image has one (**WARNING**) |
| **keycloak 26.8.2** | **9** fixable on the image that was running (pulled 2026-11-12): `java-21-openjdk-headless` ×5 (1 critical, 4 high), `sqlite-libs` ×3, `guava` | the tag had been **rebuilt upstream on 2026-11-19**; `docker pull` of the same tag, stack recreated, `infra:verify`/integration/e2e repeated; `npm run infra:rebuild` now also pulls Keycloak and MinIO (before, only the images we build were refreshed) | **4 high** (`sqlite-libs` ×3 in the RHEL 9 base, `guava` inside Keycloak) → upstream; tracked (**WARNING**) |
| **minio** (Chainguard) | – | – | **0** |

**Finding found while re-verifying (fixed):** the runtime image still contained the whole test toolchain (`jest`, `@jest/*`, `@babel/*`, `@swc/*`: 412 top-level packages, 717 MB of `node_modules`). `npm prune --omit=dev --workspace …` and even `npm ci --omit=dev --workspace …` do not remove them, because the monorepo lockfile marks them `devOptional` (an optional peer of the *mobile* workspace needs them). The `prod-deps` Dockerfile stage now re-resolves the lockfile for the API workspace alone (`npm install --package-lock-only` keeps every pinned version — verified: 0 version differences across 1 007 packages) and installs with `--omit=dev`: **331 installed packages instead of 799, 268 top-level modules instead of 412, no jest/babel/swc, image 865 MB → 737 MB**. Verified by `infra:verify` (70/70), `e2e:report` (31/31, including `sharp` thumbnails and the migration job) on the new image.
**Second finding (fixed):** the Trivy exception in `.trivyignore.yaml` used the path `node_modules/decode-uri-component/package.json`, but Trivy reports `app/node_modules/…` for the image, so the accepted exception would **not** have matched and the CI container job would have failed on an accepted finding; corrected and verified locally (`--exit-code 1` with the ignore file → exit 0, without it the finding is reported). The CI workflow itself still has not run on a runner (**NOT VERIFIED**).

Total unfixable findings in the API image (all severities, no fix released): 1 critical, 32 high, 108 medium, 91 low — Debian packages marked "will not fix / affected" (e.g. `util-linux` family) that the Node process does not execute. Re-run: `podman save <image> | trivy image --input …` (see [ci-cd](ci-cd.md)); raw reports are written to `artifacts/` (git-ignored).

## 3. Supply chain

| Control | State |
|---|---|
| Lockfile + `npm ci` in the image build | **PASS** |
| Dependency advisories gated in CI (`npm run audit:gate`, expiring exceptions) | **PASS** (3 accepted high, 0 unaccepted) |
| Image scans gated in CI (API, gateway, PostgreSQL) incl. Dockerfile/Compose misconfiguration scan | defined, **not executed in CI** (no CI run was possible here; the same Trivy commands were run locally) |
| SBOMs: npm workspace (CycloneDX, 1 664 components, generated) and per image (CI artifact) | **PASS** (npm) / defined (images) |
| Licences | `sharp` ships prebuilt **libvips (LGPL-3.0-or-later)**; shipping the image requires the LGPL notice/source offer; `(BSD-3-Clause OR GPL-2.0)` dual licences resolve to BSD → **WARNING** (legal review) |
| Base images pinned by digest, signed, mirrored | **WARNING** — tags move (this is exactly how the stale nginx and Postgres layers happened); pin by digest in the on-prem registry and refresh on a schedule |
| Rebuild cadence | `npm run infra:rebuild` (`build --pull`, pull of the Keycloak and MinIO images, `up`); proposal: weekly rebuild + scan. **Moving tags are a real exposure:** the Keycloak tag `26.8.2` carried 5 more fixable OpenJDK findings until it was pulled again |

## 4. Secrets in containers

Secrets are passed as environment variables from `.env` (git-ignored; Compose refuses `CHANGE_ME`); the API container has **no** MinIO root or PostgreSQL owner credentials (checked by `infra:verify`); the presign identity and the API's S3 identity are different and minimal.
Environment variables are visible to anyone who can `inspect` the container — Kubernetes `Secret`s / a secret manager with file mounts is the production target (**WARNING**, [deployment-readiness](deployment-readiness.md)).

## 5. Findings

| # | Finding | Class |
|---|---|---|
| C1 | API/gateway/PostgreSQL images carried 19 / 36 / 33 fixable high/critical issues; fixed or reduced to documented, justified residuals | **PASS** (fixed) |
| C2 | Remaining: `decode-uri-component` (API), `gosu` (PostgreSQL), 4 Keycloak highs, unfixable OS issues | **WARNING** |
| C3 | Postgres/Keycloak neither read-only nor capability-dropped | **WARNING** |
| C4 | Images not digest-pinned or signed | **WARNING** |
| C5 | LGPL component in the image | **WARNING** |
| C6 | CI image scanning workflow not run on a CI runner | **NOT VERIFIED** |
