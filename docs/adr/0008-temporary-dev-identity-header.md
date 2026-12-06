# ADR-0008: Temporary development identity header (until authentication)

- Status: **Superseded by [ADR-0009](0009-authentication-keycloak-oidc.md)** (2026-11-23) – the `X-User-Id` header has been removed
- Date: 2026-11-15

## Context

Report endpoints must know *who* is calling: citizens may only see their own reports; review decisions are
reserved for reviewers. Authentication (accounts, tokens, e-Devlet/phone verification) is out of scope for
Phase 2, but shipping endpoints that expose every citizen's reports anonymously is unacceptable.

## Decision

- An `ActorGuard` protects all `/reports` routes. When `AUTH_DEV_HEADER_ENABLED=true`, the caller passes
  `X-User-Id: <uuid>` of an existing, non-deleted user; the guard loads the user and their role.
- The flag defaults to **false**; then every protected request gets **401**. The API **refuses to start** with
  the flag enabled when `NODE_ENV=production` (unit-tested).
- Authorization rules are already real and enforced server-side: citizens see only their own reports
  (others' ids return 404 to prevent probing); review transitions require `REVIEWER`/`ADMIN`; `ai_pre_screened`
  can only be set by the system; content is locked once review starts.
- `scripts/api-seed-dev.sh` creates two fixed demo users (citizen, reviewer) for local use. No reports are seeded.

## Consequences

- The header is trivially spoofable – acceptable only on a developer machine. Never enable on shared hosts.
- Replacing it with token-based auth only changes how `ActorGuard` resolves the actor; services and policies stay.
