# Trafik Gözü – PostgreSQL + PostGIS
#
# Why a custom image? The upstream `postgis/postgis` image is published for
# linux/amd64 only. Building on the official multi-arch `postgres` image and
# installing PostGIS from the PGDG apt repository gives identical behaviour on
# amd64 servers (on-prem) and arm64 developer machines (Apple Silicon).
# See docs/adr/0004-local-infrastructure-docker-compose.md.

# The base tag moves with security releases: build with `--pull` (npm run infra:rebuild) to pick them up, and `apt-get upgrade`
# below applies OS fixes published after the base image was built (found by the image scan, docs/devops/container-security.md).
ARG PG_MAJOR=17
FROM docker.io/library/postgres:${PG_MAJOR}-bookworm

ARG PG_MAJOR=17
ARG POSTGIS_MAJOR=3

RUN set -eux; \
    apt-get update; \
    apt-get -y --no-install-recommends upgrade; \
    apt-get install -y --no-install-recommends \
        "postgresql-${PG_MAJOR}-postgis-${POSTGIS_MAJOR}" \
        "postgresql-${PG_MAJOR}-postgis-${POSTGIS_MAJOR}-scripts"; \
    rm -rf /var/lib/apt/lists/*

COPY initdb/ /docker-entrypoint-initdb.d/

HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=5 \
    CMD pg_isready -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-postgres}" || exit 1
