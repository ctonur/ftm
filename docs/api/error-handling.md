# API error handling

One mechanism produces every error response: `AllExceptionsFilter` (`services/api/src/modules/common/filters/all-exceptions.filter.ts`). Domain code throws
`AppException(code, message, status, details?)`; framework errors (validation, body parser, guards) and database errors are mapped by the same filter;
anything unknown becomes `500 INTERNAL_ERROR` with a generic message. **Tested:** `test/security.int-spec.ts` (no stack/SQL/path/library names in any error body),
`test/api.int-spec.ts`, `test/rate-limit.int-spec.ts`, `src/modules/common/common.spec.ts`.

## 1. Envelope

```jsonc
// success                                     // error
{ "data": { … },                               { "error": { "code": "VALIDATION_FAILED",
  "meta": { "correlationId": "…" } }                         "message": "Request validation failed.",
                                                             "details": [ { "field": "location.latitude", "message": "…" } ] },
// list: meta adds page, pageSize,               "meta": { "correlationId": "…" } }
// totalItems, totalPages
```

Every response — success or error, including 404 for unknown routes, 401 and 429 — carries the headers `X-Correlation-Id` (client-supplied if 8–100 safe characters, else generated) and
`X-Trace-Id` (W3C trace id, joined from an incoming `traceparent` or newly started). `Cache-Control: no-store` is set on all API responses. A response never contains a stack trace, SQL, file paths,
library names or the internal exception class; those are logged server-side with the same correlation id.

## 2. Error codes

| HTTP | `error.code` | Meaning / what the client should do |
|---|---|---|
| 400 | `VALIDATION_FAILED` | body/query failed validation; `details[]` has `field` + `message`. Fix the request, do not retry unchanged. Unknown properties are rejected (mass-assignment guard) |
| 400 | `BAD_REQUEST` | malformed JSON, non-UUID id in the path, referenced row missing |
| 400 | `UPLOAD_INTERRUPTED` | the client connection dropped during an API-proxied upload — repeat the same PUT |
| 401 | `UNAUTHORIZED` | no bearer token |
| 401 | `TOKEN_INVALID` | signature/issuer/audience/type/`sub` wrong or token malformed — log in again |
| 401 | `TOKEN_EXPIRED` | access token expired — refresh the token and retry once |
| 403 | `FORBIDDEN` | authenticated, but the role is not allowed, the account has no application role, or it is deactivated |
| 404 | `REPORT_NOT_FOUND`, `NOT_FOUND`, `UPLOAD_NOT_FOUND`, `USER_NOT_FOUND` | the resource does not exist **or belongs to someone else** (deliberately indistinguishable, so ids cannot be probed) |
| 404 | `EVIDENCE_NOT_AVAILABLE` | a thumbnail does not exist (videos, HEIC, failed jobs) |
| 409 | `VERSION_CONFLICT` | optimistic lock lost (`PATCH` with a stale `version`) — re-read and retry |
| 409 | `IDEMPOTENCY_CONFLICT` | `Idempotency-Key` reused with a different payload — client bug, use a new key |
| 409 | `CONFLICT` | unique violation (e.g. e-mail already linked to another login) |
| 409 | `DUPLICATE_EVIDENCE` | the same file (SHA-256) is already attached to the report |
| 409 | `EVIDENCE_ALREADY_UPLOADED` | evidence is already verified; it cannot be uploaded again |
| 409 | `UPLOAD_IN_PROGRESS` | a verification of this evidence is running — wait and call `complete` again (idempotent) |
| 409 | `UPLOAD_CHANGED` | the staged file changed while it was being verified — upload again |
| 409 | `EVIDENCE_NOT_AVAILABLE` | download requested before the evidence was uploaded |
| 410 | `UPLOAD_EXPIRED` | the upload reference expired, was superseded or aborted — request a new authorization |
| 411 | `LENGTH_REQUIRED` | API-proxied upload without `Content-Length` |
| 413 | `PAYLOAD_TOO_LARGE` | JSON body above `REQUEST_BODY_LIMIT` (100 kB), or a proxied upload longer than declared |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | proxied upload `Content-Type` differs from the declared type |
| 422 | `INVALID_STATUS_TRANSITION` | transition not allowed, content edit outside DRAFT, cancelling a submitted report, evidence change on a submitted report |
| 422 | `EVIDENCE_INCOMPLETE` | submit while evidence is missing/not verified (`details` lists the problems) |
| 422 | `UPLOAD_INCOMPLETE` | `complete` before all bytes/parts arrived (`details`: missing parts) — the upload stays usable |
| 422 | `EVIDENCE_INTEGRITY_FAILED` | size or SHA-256 differs from what the device declared (staged bytes discarded, audited) |
| 422 | `EVIDENCE_TYPE_MISMATCH` | file content does not match the declared type (e.g. an executable named `.jpg`) |
| 422 | `EVIDENCE_DURATION_EXCEEDED` | video (measured from the container) is longer than the category limit |
| 422 | `EVIDENCE_UNREADABLE` | video container could not be read |
| 429 | `RATE_LIMITED` | request budget used up; honour `Retry-After` (seconds). Headers `RateLimit-Limit/-Remaining/-Reset` on authenticated routes |
| 429 | `UPLOAD_LIMIT_REACHED` | too many upload attempts for one evidence (20) |
| 503 | `SERVICE_UNAVAILABLE` | database/storage/identity provider unreachable — retry with back-off |
| 500 | `INTERNAL_ERROR` | unexpected; details only in the logs (search by `X-Correlation-Id`) |

Plain framework errors without a domain code are returned as `HTTP_<status>` (never observed in the tests).

## 3. Status-code rules

* `400` = the request is malformed or invalid, `401` = who are you, `403` = you may not do this at all (role), `404` = not found **or not yours** (never `403` for objects, to avoid an existence oracle),
  `409` = state conflict that a retry of the *same* request will not fix, `410` = this reference is gone for good, `422` = well-formed request that violates a business rule,
  `429` = slow down, `503` = dependency down.
* `POST /reports` answers `201` for a new draft and `200` for an idempotent replay with the same `Idempotency-Key`.
* Successful mutations that return nothing answer `204` (`DELETE`).

## 4. Retry guidance (what the mobile engine implements)

| Situation | Behaviour |
|---|---|
| network error, `408`, `429`, `502`, `503`, `504` | retried automatically (1 s, then 4 s) — only for idempotent calls (create with key, authorize, complete, submit, reads, presigned PUTs) |
| storage `403` on a presigned URL | URL expired → fetch fresh URLs for the same upload reference; not a retry of the same URL |
| `410 UPLOAD_EXPIRED`, `UPLOAD_NOT_FOUND` | new upload authorization |
| `UPLOAD_INCOMPLETE` | ask the API which parts are missing, send only those |
| `422 EVIDENCE_*` verification errors | final: the file is marked "rejected" and the user must replace it |
| `401 TOKEN_EXPIRED` | one token refresh, then the request is repeated |

## 5. Logging of errors

`4xx` are logged at `warn` with `correlationId`, `code`, `status`; `5xx` at `error` including the exception (with `trace_id`/`span_id` from the request). `authorization`, `cookie` and e-mail
fields are redacted in every log line. Counters: `http_server_request_duration_seconds{status_class="5xx"}`, `tg_rate_limited_total`, `tg_evidence_verification_total{result}` (docs/observability).
