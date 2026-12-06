# ADR-0007: Backend – NestJS modular monolith with Prisma

- Status: Accepted
- Date: 2026-11-15

## Context

Phase 2 needs a REST API over PostgreSQL/PostGIS. The team is TypeScript-first (mobile, shared packages).
Operational simplicity matters for on-premise operators (ADR-0003), and domain boundaries are still evolving.

## Decision

- **NestJS 12** on **Node.js 22 LTS**, TypeScript strict, **native ESM** (NestJS 12 packages are ESM-only).
- **Modular monolith** in `services/api/src/modules/`: `health`, `users`, `reports`, `evidence`, `locations`,
  `notifications`, `audit`, `common` (+ `prisma` infrastructure module). Modules interact only through
  exported providers; no module reaches into another's tables except via its service/repository.
  Not split into microservices until there is a concrete scaling or ownership reason.
- **Prisma ORM 7** with the `prisma-client` generator (ESM output in `src/generated/`, git-ignored) and the
  `@prisma/adapter-pg` driver adapter. Migrations are versioned SQL under `prisma/migrations` and applied with
  `prisma migrate deploy` (Compose job `api-migrate`).
- PostGIS `geography(Point,4326)` is declared `Unsupported` in Prisma and accessed via parameterised raw SQL in
  `LocationsRepository` (tagged templates only – never string concatenation).
- HTTP conventions: URI versioning `/api/v1/...`; response envelope `{ data, meta }` / `{ error, meta }` with
  stable `error.code`; `X-Correlation-Id` on every response (client id accepted if safe, otherwise generated),
  propagated via AsyncLocalStorage into logs and audit rows; pino JSON logs with redaction; class-validator DTOs
  with `whitelist` + `forbidNonWhitelisted`; offset pagination (`page`, `pageSize` ≤ 100) with `meta.totalItems`.
- Tests: **Jest 30** (as required by the project brief) in native-ESM mode via `@swc/jest`, Supertest for HTTP.
  Integration tests boot the real `AppModule` with the production pipeline (`configureApp`) against a real
  PostgreSQL/PostGIS database `<db>_test`.

## Consequences

- Jest ESM needs `--experimental-vm-modules` (wrapped in npm scripts). NestJS 12's scaffold default is Vitest;
  we deliberately chose Jest for consistency with the mobile app and the brief.
- Raw SQL for locations must stay inside `LocationsRepository`.
- `prisma` CLI is a runtime dependency of the image so the container can run migrations.

## Alternatives considered

- **Vitest** (NestJS 12 default) – fine, but would split test tooling across the repo.
- **TypeORM / Drizzle** – Prisma chosen for migration workflow and typed client; PostGIS needs raw SQL in every option.
- **Microservices** – premature; adds network, deployment and consistency costs for operators.
