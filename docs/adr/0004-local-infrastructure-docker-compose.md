# ADR-0004: Local infrastructure with Docker Compose

- Status: Accepted
- Date: 2026-11-14

## Context

Developers need a reproducible local backend that matches the on-prem target, on both amd64 and arm64
(Apple Silicon) machines, using Docker or Podman.

## Decision

`infrastructure/docker/docker-compose.yml` with:

- **PostgreSQL 17 + PostGIS 3** built from the official multi-arch `postgres:17-bookworm` image plus PGDG
  `postgresql-17-postgis-3` packages. *Reason:* the upstream `postgis/postgis` image is amd64-only, which fails
  or runs emulated on arm64.
- **MinIO** from `cgr.dev/chainguard/minio`. *Reason:* MinIO no longer publishes freely pullable community
  images on Docker Hub / Quay (pulls return "unauthorized"/"denied" as of 2026-11). Chainguard's image is
  minimal, non-root, multi-arch and actively rebuilt. The image is configurable via `MINIO_IMAGE` and should be
  pinned by digest for deployments.
- `minio-init` one-shot job creates the private evidence bucket.
- Health checks: `pg_isready` + PostGIS extension present; `mc ready local` for MinIO (image has no curl/wget).
- Named volumes; `no-new-privileges`; a single **`internal: true`** network – no outbound internet, **no
  published host ports**. A separate `docker-compose.dev-ports.yml` override publishes ports on `127.0.0.1` only.
- All credentials from `.env` with `${VAR:?}` so Compose fails fast if unset; `scripts/compose.sh` also refuses
  to start while passwords are still `CHANGE_ME`, and auto-selects Docker or Podman.
- `scripts/verify-infra.sh` (`npm run infra:verify`) checks health, PostGIS, bucket privacy, network isolation
  and persistence across `down`/`up`.
- Known trade-off: the dev-ports override attaches a non-internal network, so containers regain outbound
  internet while it is active (verified). It is opt-in and documented.

## Consequences

- First `up` builds the Postgres image (~1 min, needs internet for apt).
- Chainguard's free tier only offers `:latest`; for reproducibility, pin `MINIO_IMAGE` to a digest, or mirror
  into the on-prem registry. MinIO's licence (AGPLv3) must be reviewed by the operator; SeaweedFS or Garage are
  S3-compatible fallbacks.

## Alternatives considered

- `postgis/postgis` – amd64 only. `bitnamilegacy/minio` – frozen, no updates. Both rejected.
