# API inventory — architecture view

The complete, generated list of operations (method, path, access, rate-limit class, success/error codes) is **[docs/api/api-inventory.md](../api/api-inventory.md)**; it is produced from the OpenAPI
snapshot by `scripts/gen-api-inventory.mjs`, and a test (`docs-consistency.int-spec.ts`) fails if that snapshot differs from the running API. This page only places the API in the architecture.

## Surface

| Group | Operations | Consumers | Authentication |
|---|---|---|---|
| Public | `GET /health`, `/health/live`, `/categories` | orchestrator probes, mobile app (catalogue) | none (health is not rate limited; the catalogue is) |
| Identity | `GET /me` | mobile app | any role |
| Reports | `GET/POST /reports`, `GET/PATCH/DELETE /reports/{reportId}`, `POST /reports/{reportId}/submit` | mobile app (citizen), future reviewer console | CITIZEN (create, submit, cancel), CITIZEN/REVIEWER/ADMIN (read), status changes by REVIEWER/ADMIN |
| Evidence | list/get/add/remove, `…/uploads` (authorize, resume, complete, abort), `…/content` (fallback), `…/download-url`, `…/thumbnail-url` | mobile app, future reviewer console | CITIZEN (mutations), CITIZEN/REVIEWER/ADMIN (reads) |

Not part of this API (by design): object storage (devices talk to the storage gateway with short-lived signed URLs), Keycloak (OIDC endpoints), metrics (internal port).

## Contract rules

* URI versioning (`/api/v1`); additive changes only inside a version. Optional new fields were added in this review (`incidentUtcOffsetMinutes`, `createdAt`, evidence `width/height/fps/capturedUtcOffsetMinutes`, location `source/capturedAt/mockProvider`,
  query-compatible). The path *parameter names* changed from `{id}` to `{reportId}` — the URLs are identical, only the OpenAPI document is more precise.
* Every resource id in a path is a UUID and nested resources repeat their parents' ids (`/reports/{reportId}/evidence/{evidenceId}/uploads/{uploadId}`); a child is only reachable through *its own* parent
  (tested: another report's evidence id under your report id → 404).
* All bodies are JSON in the `{ data, meta }` / `{ error, meta }` envelope; evidence bytes never travel in a JSON body.
* Authorization is by role **and** ownership; objects of other users answer 404. See [security-review](../security/security-review.md).
