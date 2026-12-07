---
name: ownership-limits-in-api-monolith
description: backend-core cannot write services/api/test/**, version.ts, package.json, src/config, docs/api; what works instead
metadata:
  type: feedback
---

ownership_guard (2026-12-06, TG-0029): backend-core CAN write `src/modules/{reports,locations,users,audit}/**` including `*.spec.ts` there, `prisma/**`, `docs/{location,database,services/report-service.md}`. It CANNOT write `services/api/test/**` (qa), `src/version.ts`, `package.json`, `src/config/**`, `src/modules/common/**` (backend-platform), `docs/api/**` (architect).

**Why:** hook-enforced; bypassing via Bash would defeat the ownership model.
**How to apply:** unit tests next to the code; integration tests that must live in `test/` are staged under `services/api/prisma/qa-handoff/` (owned path), run with a temp jest config, and handed to qa via ticket. Version bump / snapshot / env.ts additions go to tickets up front (open them early, not at the end). Before starting a Faz task, check which of these the task implies.
