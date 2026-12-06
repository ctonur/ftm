# API

**Status: implemented (Phase 2; reporting workflow Phase 4; media upload Phase 5; hardened in the pre-Phase-7 review, API version 0.6.0)** – `services/api`, NestJS, see [ADR-0007](../adr/0007-backend-nestjs-modular-monolith.md).

Generated inventory of every operation (auth, role, rate-limit budget, error codes): [api-inventory](api-inventory.md) · error mechanism: [error-handling](error-handling.md) · limits and hardening: [ADR-0013](../adr/0013-api-hardening-and-observability.md).

- Live docs: **Swagger UI** at `/api/docs`, OpenAPI JSON at `/api/docs/openapi.json` (YAML: `/api/docs/openapi.yaml`).
- Snapshot of the spec: [openapi.json](openapi.json) – compared with the generated document by `docs-consistency.int-spec`, so it cannot silently go stale (the live document is authoritative).
- Swagger is **off by default when `NODE_ENV=production`**; `SWAGGER_ENABLED=true|false` overrides.

## Endpoints (v1)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/v1/health` | public | Readiness: DB + PostGIS + evidence/staging/derived buckets (200 or 503) |
| GET | `/api/v1/health/live` | public | Liveness (no dependency checks) |
| GET | `/api/v1/me` | any role | Current user (provisioned from Keycloak on first call), token roles |
| GET | `/api/v1/categories` | public | Enabled violation categories with their evidence rules (initially only `illegal_parking` – "Yanlış Park") |
| GET | `/api/v1/reports` | any role | List reports (citizens: own, drafts only with `status=draft`; reviewers/admins: all non-draft) |
| GET | `/api/v1/reports/{reportId}` | any role | Report detail (location, evidence metadata + upload state, status history) |
| POST | `/api/v1/reports` | CITIZEN | Create a **draft** (header `Idempotency-Key` required) – 201, or 200 on replay |
| GET | `/api/v1/reports/{reportId}/evidence` | reporter; REVIEWER/ADMIN for submitted reports | List the evidence of a report (metadata, upload state, measured media properties) – added in 0.6.0 |
| GET | `/api/v1/reports/{reportId}/evidence/{evidenceId}` | same | One evidence item – added in 0.6.0 |
| POST | `/api/v1/reports/{reportId}/evidence` | CITIZEN (reporter) | Add an evidence item (metadata) to a draft (limits + duplicate check) |
| DELETE | `/api/v1/reports/{reportId}/evidence/{evidenceId}` | CITIZEN (reporter) | Remove an evidence item from a draft; stored/staged/derived bytes are discarded |
| POST | `/api/v1/reports/{reportId}/evidence/{evidenceId}/uploads` | CITIZEN (reporter) | **Upload authorization**: upload reference + short-lived presigned PUT URL(s) for direct upload |
| GET | `/api/v1/reports/{reportId}/evidence/{evidenceId}/uploads/{uploadId}` | CITIZEN (reporter) | Resume: stored parts + fresh URLs for the missing parts |
| POST | `/api/v1/reports/{reportId}/evidence/{evidenceId}/uploads/{uploadId}/complete` | CITIZEN (reporter) | Server verifies (size, SHA-256, type, video length), promotes to the evidence bucket, records metadata. Idempotent |
| DELETE | `/api/v1/reports/{reportId}/evidence/{evidenceId}/uploads/{uploadId}` | CITIZEN (reporter) | Abort an upload; staged bytes and multipart parts are discarded |
| PUT | `/api/v1/reports/{reportId}/evidence/{evidenceId}/content` | CITIZEN (reporter) | **Fallback**: upload through the API (raw bytes); same verification |
| GET | `/api/v1/reports/{reportId}/evidence/{evidenceId}/download-url` | reporter; REVIEWER/ADMIN for submitted reports | Short-lived presigned download of the verified original (audited) |
| GET | `/api/v1/reports/{reportId}/evidence/{evidenceId}/thumbnail-url` | same | Short-lived URL of the derived thumbnail (metadata stripped), if any |
| POST | `/api/v1/reports/{reportId}/submit` | CITIZEN (reporter) | `draft → submitted` once all evidence is verified; idempotent |
| DELETE | `/api/v1/reports/{reportId}` | CITIZEN (reporter) | Cancel a draft (204); submitted reports cannot be deleted |
| PATCH | `/api/v1/reports/{reportId}` | any role | Edit draft content (reporter) or change status (REVIEWER/ADMIN per rules) |

**Authentication:** `Authorization: Bearer <Keycloak access token>` on every non-public endpoint
([ADR-0009](../adr/0009-authentication-keycloak-oidc.md), [authentication guide](../security/authentication.md)).
The API identifies the caller only by the verified token's `sub`; client-supplied user ids are ignored or rejected.

## Conventions

**Versioning** – URI: `/api/v1/...`. Unversioned or unknown versions return 404.

**Envelope**

```jsonc
// success
{ "data": { ... }, "meta": { "correlationId": "…" } }
// list
{ "data": [ ... ], "meta": { "correlationId": "…", "page": 1, "pageSize": 20, "totalItems": 57, "totalPages": 3 } }
// error
{ "error": { "code": "VALIDATION_FAILED", "message": "Request validation failed.",
             "details": [{ "field": "location.latitude", "message": "…" }] },
  "meta": { "correlationId": "…" } }
```

**Correlation id** – send `X-Correlation-Id` (8–100 chars `[A-Za-z0-9._:-]`) or one is generated. Echoed in
the response header and `meta`, written to every log line and audit row.

**Pagination** – `page` (≥1, default 1), `pageSize` (1–100, default 20). Ordering is stable (`id` tie-breaker).
`GET /reports` also accepts `status`, `category`, `reporterId` (reviewers only), `sortBy` (`createdAt` |
`incidentAt`), `sortOrder` (`asc` | `desc`).

**Validation** – unknown properties are rejected (400), so clients cannot set `status`, `reporterId`, etc. on create.
`incidentAt` must be ISO-8601, not in the future (5 min skew), at most 90 days old.

**Trace context** – every response carries `X-Correlation-Id` and `X-Trace-Id`; an incoming W3C `traceparent` is joined (logs carry `trace_id`/`span_id`).

**Limits** – JSON bodies ≤ `REQUEST_BODY_LIMIT` (default 100 kB → `413`); evidence bytes never travel as JSON. Rate limits per minute (defaults): 600 per client IP across all routes (checked *before* authentication), 120 per user and route, 30 per user for expensive "write" routes (create report, upload/download authorization, `complete`). Exceeding a budget returns `429 RATE_LIMITED` with `Retry-After`; `/health*` and `/metrics` are never limited. Counters are per API process. All responses are `Cache-Control: no-store`.

**Time and location** – instants are UTC ISO-8601; `incidentUtcOffsetMinutes` / `capturedUtcOffsetMinutes` preserve the device's original offset. Everything the device reports (time, coordinates, `source`, `mockProvider`) is a **claim**, never verified by the platform ([gps-and-time](../location/gps-and-time.md)); `createdAt` is the server's time.

**Concurrency** – `PATCH` requires the `version` you last read; a stale version returns `409 VERSION_CONFLICT`.

## Error codes

| HTTP | code | When |
|---|---|---|
| 400 | `VALIDATION_FAILED` | DTO/query validation failed (see `details`) |
| 400 | `BAD_REQUEST` | Malformed JSON, non-UUID id |
| 401 | `UNAUTHORIZED` | No bearer token |
| 401 | `TOKEN_INVALID` | Bad signature, issuer, audience, token type or format |
| 401 | `TOKEN_EXPIRED` | Access token expired – refresh and retry |
| 403 | `FORBIDDEN` | Role not allowed, no application role, or account deactivated |
| 404 | `REPORT_NOT_FOUND` / `NOT_FOUND` / `UPLOAD_NOT_FOUND` | Unknown id, or another citizen's report/evidence/upload |
| 409 | `VERSION_CONFLICT` | Optimistic-lock failure |
| 409 | `CONFLICT` | E-mail already linked to a different login |
| 409 | `IDEMPOTENCY_CONFLICT` | `Idempotency-Key` reused with a different payload |
| 411 | `LENGTH_REQUIRED` | Evidence upload without `Content-Length` (chunked) |
| 413 | `PAYLOAD_TOO_LARGE` | Upload body longer than the declared size |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Upload `Content-Type` differs from the declared `mimeType` |
| 400 | `UPLOAD_INTERRUPTED` | Client connection dropped during upload – retry the same PUT |
| 422 | `INVALID_STATUS_TRANSITION` | Transition not allowed, content edit outside draft, cancelling a non-draft |
| 422 | `EVIDENCE_INTEGRITY_FAILED` | Uploaded bytes' SHA-256 or size differ from the declaration (object discarded, audited) |
| 422 | `EVIDENCE_INCOMPLETE` | Submit while evidence is not yet uploaded (`details` lists the files) |
| 422 | `UPLOAD_INCOMPLETE` | `complete` before all bytes/parts are stored (`details` lists missing parts); the upload stays usable |
| 422 | `EVIDENCE_TYPE_MISMATCH` | File content does not match the declared type (e.g. executable renamed `.jpg`); staged bytes discarded |
| 422 | `EVIDENCE_DURATION_EXCEEDED` | Video (as measured from the container) is longer than the category limit |
| 422 | `EVIDENCE_UNREADABLE` | Video container cannot be read (duration unknown) |
| 409 | `UPLOAD_IN_PROGRESS` | Another completion/verification of this evidence is running |
| 409 | `UPLOAD_CHANGED` | The staged file changed during verification – upload again |
| 409 | `EVIDENCE_ALREADY_UPLOADED` | Evidence is already verified; it cannot be uploaded again |
| 409 | `DUPLICATE_EVIDENCE` | The same file (SHA-256) is already attached to the report |
| 409 | `EVIDENCE_NOT_AVAILABLE` | Download requested before the evidence is uploaded |
| 404 | `EVIDENCE_NOT_AVAILABLE` | No thumbnail exists (videos, HEIC, failed jobs) |
| 410 | `UPLOAD_EXPIRED` | Upload reference expired, superseded or aborted – request a new authorization |
| 429 | `UPLOAD_LIMIT_REACHED` | Too many upload attempts for one evidence (20) |
| 429 | `RATE_LIMITED` | A rate-limit budget was exceeded (see Limits); wait for `Retry-After` seconds |
| 503 | `SERVICE_UNAVAILABLE` | Health: dependency down; or Keycloak JWKS unreachable |
| 500 | `INTERNAL_ERROR` | Unexpected (details logged, never returned) |

## Status transitions

| From | To | Who |
|---|---|---|
| draft | submitted | reporter, only via `POST …/submit` (all evidence verified) |
| submitted | processing | **system only** (future on-prem analysis pipeline) |
| submitted, processing | under_review | reviewer |
| under_review | approved_for_review, rejected (reason required) | reviewer |
| approved_for_review, rejected | closed | reviewer |

`approved_for_review` means the report passed the platform's internal pre-review. It is **not** an acceptance by
EGM or any authority. There is no status that represents a fine; AI output is advisory
([ADR-0005](../adr/0005-ai-advisory-human-decision.md)). Every change writes `report_status_history` and an
`audit_logs` row in the same transaction.

## Reporting and media upload flow (Phases 4–5, [ADR-0010](../adr/0010-reporting-workflow-evidence-preservation.md), [ADR-0011](../adr/0011-direct-media-upload-signed-urls.md))

```bash
# TOKEN: see docs/security/authentication.md ("Getting a token for curl")
API=http://127.0.0.1:8080/api/v1
SHA=$(shasum -a 256 photo.jpg | cut -d' ' -f1); SIZE=$(wc -c < photo.jpg | tr -d ' ')

# 1. create draft (retry with the SAME key → same report, 200)
curl -X POST $API/reports -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{"category":"illegal_parking","incidentAt":"2026-11-30T08:00:00+03:00",
       "location":{"latitude":41.0082,"longitude":28.9784,"accuracyM":8},
       "evidence":[{"kind":"photo","mimeType":"image/jpeg","sizeBytes":'$SIZE',"sha256":"'$SHA'","originalFilename":"photo.jpg"}]}'
# → data.id, data.evidence[0].id / uploadsPath

# 2. upload authorization → presigned URL (no credentials to keep, valid ~15 min)
curl -X POST "http://127.0.0.1:8080<uploadsPath>" -H "Authorization: Bearer $TOKEN"
# → data.uploadId, data.mode ("single" | "multipart"), data.url (single) or data.parts[].url (multipart), data.completePath

# 3. PUT the original bytes straight to storage – NO Authorization header (the URL is the credential)
curl -X PUT "<data.url>" -H 'Content-Type: image/jpeg' --data-binary @photo.jpg
#    multipart: PUT part N (data.partSize bytes each, last one smaller) to data.parts[N-1].url

# 4. complete → the server verifies and records the evidence (verified: true)
curl -X POST "http://127.0.0.1:8080<data.completePath>" -H "Authorization: Bearer $TOKEN"

# 5. submit → status "submitted", data.trackingCode (e.g. TG-2026-000042)
curl -X POST $API/reports/<id>/submit -H "Authorization: Bearer $TOKEN"
```

The presigned URLs point at the **storage gateway** (`STORAGE_PUBLIC_URL`, default `http://localhost:9100`), not at MinIO.

**Rules**
- Accepted media: `image/jpeg`, `image/png`, `image/heic`, `image/heif`, `image/webp`, `video/mp4`, `video/quicktime`;
  up to 500 MB per file. Category limits (e.g. 1–5 files, video ≤ 60 s for `illegal_parking`) come from `GET /categories`.
- The server checks size, SHA-256, **file content vs. declared type** and, for videos, the **duration read from the container**.
- Files up to 16 MiB use one PUT; larger files use multipart (16 MiB parts, one presigned URL per part).
- **Retry/resume:** a failed or interrupted PUT can simply be repeated. For multipart, `GET …/uploads/{uploadId}` lists the stored parts and issues
  fresh URLs for the rest. An expired URL (storage answers 403 "expired") is replaced by calling the same GET; an expired reference (410) needs a new authorization.
- **Originals** are stored unchanged (EXIF intact) at `reports/{reportId}/evidence/{evidenceId}` in the private, versioned bucket. **Thumbnails** are
  separate objects in `<bucket>-derived` (480 px JPEG, no metadata). The API never returns permanent object URLs.
- **Downloads:** `download-url` / `thumbnail-url` return presigned GET URLs valid for 5 minutes (`DOWNLOAD_URL_TTL_SECONDS`); each issuance is audited.
- `processingStatus` on an evidence item: `processing` right after upload, then `ready` (or `failed` if the thumbnail job failed; the evidence is unaffected).

`npm run e2e:report` runs this flow against the running stack (Keycloak PKCE login, direct and multipart upload through the gateway, MinIO byte comparison,
thumbnail, downloads, reviewer decision, cancellation).
