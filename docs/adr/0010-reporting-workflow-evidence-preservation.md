# ADR-0010: Citizen reporting workflow and original-evidence preservation

- Status: Accepted
- Date: 2026-11-30

## Context

Phase 4 delivers the citizen workflow: choose a violation, capture or pick photos/videos, add an optional
description, capture location and time, review, confirm, submit and receive a tracking number. Mobile networks
are unreliable, users double-tap, apps get killed mid-upload. Evidence may later matter in an official process,
so the **original files must be preserved unchanged, including EXIF**. Only "Yanlış Park" is offered at first,
but more categories will follow. A received report must never look like it has been accepted by EGM or any
other authority (ADR-0005: humans decide; the platform does not issue fines).

## Decision

### Statuses (backend-controlled)
`DRAFT → SUBMITTED → (PROCESSING) → UNDER_REVIEW → APPROVED_FOR_REVIEW | REJECTED → CLOSED`.
`DRAFT → SUBMITTED` only through `POST /reports/{id}/submit` (it verifies the evidence first). `PROCESSING` is
system-only (reserved for the future on-prem analysis pipeline); all other transitions are reviewer-only. The old
values `AI_PRE_SCREENED`/`FORWARDED_TO_AUTHORITY` were renamed in place (`ALTER TYPE … RENAME VALUE`) so existing
rows keep their history. `APPROVED_FOR_REVIEW` means "passed the platform's internal pre-review", **not** an
official acceptance. Every user-facing text says so.

### Categories as data
A `violation_categories` table (code, Turkish label/description, icon, `enabled`, sort order, evidence limits,
allowed media kinds, max video length) replaces the Postgres enum. The client gets only enabled categories from
`GET /api/v1/categories` (public) and validates against the server's rules. The catalogue is seeded with ten
codes and only `illegal_parking` is enabled. Adding a category is an `UPDATE`/`INSERT`, not a code change.

### Three-step submission (create → upload → submit)
1. `POST /reports` creates a **DRAFT** with location, description and the declared evidence metadata
   (`mimeType`, `sizeBytes`, `sha256` computed on the device, `capturedAt`). A client-generated
   **`Idempotency-Key`** (UUID) header is required and stored as `client_request_id`, unique per reporter.
   A replay returns the same report (200). Reusing a key with a different payload returns 409.
2. `PUT /reports/{id}/evidence/{eid}/content` streams the **raw bytes** to MinIO (no multipart form, no
   re-encoding), computing SHA-256 and size on the fly. A mismatch with the declared values deletes the object
   and returns 422 `EVIDENCE_INTEGRITY_FAILED`, which is audited. Content-Type must match the declaration and
   Content-Length is required. Re-uploading verified evidence is a no-op. The DB enforces
   `server_sha256 = sha256` for `UPLOADED` rows.
3. `POST /reports/{id}/submit` checks that all evidence is verified (422 `EVIDENCE_INCOMPLETE` otherwise), moves
   the report to `SUBMITTED` atomically and returns the tracking code. Calling it again changes nothing.

A DRAFT can be cancelled (`DELETE`, soft delete plus object removal). Submitted reports cannot be deleted by
citizens. Reviewers never see drafts.

### Mobile: local-first drafts
Drafts live in the app's document directory (`report-drafts/<id>/`: `draft.json` plus byte copies of the media).
They survive restarts and are scoped to the logged-in user. The submission engine is single-flight per draft.
It persists its progress (server id, per-file upload state, idempotency key) after every step, so an interrupted
submission resumes without creating a duplicate. Files already uploaded are skipped. The UI also blocks
double taps synchronously. Local copies are deleted only after the server has verified every file and accepted
the submission.

### Evidence preservation (verified in the native sources of the installed Expo modules)
- Camera: `takePictureAsync({ quality: 1, exif: true })`; video via `recordAsync`.
- Gallery: `expo-image-picker` with `quality: 1`, `allowsEditing: false`,
  `preferredAssetRepresentationMode: Current` (no HEIC→JPEG transcoding) and `videoExportPreset: Passthrough`.
  On Android this is a raw byte copy. On iOS JPEG/HEIC/WebP data is returned unchanged.
- Upload: `expo-file-system` `File.upload` with `UploadType.BINARY_CONTENT` (sends the file as-is).
  The hash comes from `File.digest('SHA-256')` over the stored copy and is verified by the server.
- **EXIF is never stripped from originals.** Any future redaction for display or sharing must work on derived
  copies.

### Storage
MinIO buckets `tg-evidence` (plus `tg-evidence-test` for tests) are private and **versioned**, so an overwrite or
delete never silently destroys an earlier version. The API uses its own least-privilege user (`tg-api`): object
get/put/delete/version and multipart permissions on the evidence buckets only. It cannot create buckets, change
versioning or policies, or make anything public. The root credentials stay with the init job.

### Location privacy
Coordinates come from the device GPS (with an accuracy value and a mocked-location flag on Android).
**No reverse geocoding** (`reverseGeocodeAsync` sends coordinates to Google or Apple). Address lookup can come
later from an on-prem geocoder.

## Consequences

- Duplicate reports from retries, double taps or restarts are prevented at three levels: UI guard, single-flight
  engine, and the server's idempotency key.
- Resumability is per file, not per byte. A cancelled 200 MB upload restarts that file.
- Known limitation: iOS's picker **re-encodes PNG** images (a native module behaviour). Other formats arrive
  unchanged. The server hash still guarantees that what is stored equals what the device sent.
- `PROCESSING` stays unused until the analysis pipeline exists. Reviewers move reports manually.
- Storage costs grow with versioning. A retention and lifecycle policy is a later decision.
