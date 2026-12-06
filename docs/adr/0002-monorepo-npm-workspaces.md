# ADR-0002: Monorepo with npm workspaces

- Status: Accepted
- Date: 2026-11-14

## Context

Mobile app, admin web and API share domain types and validation rules. Drift between them causes bugs
(e.g. the app accepting input the API rejects).

## Decision

- Single repository, **npm workspaces** (`apps/mobile`, `packages/*`; services are added when implemented).
- Shared packages are **source-only TypeScript** (`main: src/index.ts`), no build step; Metro and Jest compile them.
- A root `overrides` entry pins `react` to the version required by the Expo SDK to guarantee a single React copy
  (duplicate React breaks hooks – observed during Phase 1 setup).

## Consequences

- One `npm install`, one lockfile. Simple, no extra tooling.
- If services in other languages (e.g. Python for AI) are added, they live in the repo but outside npm workspaces.
- Revisit (pnpm / Turborepo) if install or CI times become a problem.

## Alternatives considered

- **pnpm** – stricter and faster, but React Native/Metro needs extra hoisting config; deferred.
- **Polyrepo** – rejected; shared contracts would drift.
