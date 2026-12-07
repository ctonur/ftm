---
name: local-api-test-run-recipe
description: how API integration tests and rollback-check were run locally, side effects to undo, what the sandbox denies
metadata:
  type: reference
---

- Unit: `npm test -w @trafik-gozu/api`. Integration needs host ports: `DEV_PORTS=1 scripts/compose.sh up -d`, then `npm run test:api:integration` (from repo root; script sources .env itself). **DEV_PORTS re-attaches containers to a network with outbound internet (breaks "no egress" rule): always revert with `scripts/compose.sh up -d --remove-orphans` when done.**
- Rollback check: `npm run migration:rollback-check -- <migration-name>` (uses latest backups/*.tar.enc, throwaway container, network none).
- Schema drift (migration vs schema.prisma) without secrets: throwaway `docker run` of the local postgis image on 127.0.0.1:<port> with a random password, `prisma migrate deploy`, `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code`, remove container.
- The auto-mode classifier denies agents sourcing `.env` to build DB URLs themselves; use the repo scripts instead.
- jest `--runTestsByPath` does not work for files outside `test/` with the project config; use a temp config with its own testMatch (same globalSetup/setupFiles).
