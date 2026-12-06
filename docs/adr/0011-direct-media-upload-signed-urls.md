# ADR-0011: Direct media upload with short-lived signed URLs

- Status: Accepted
- Date: 2026-12-01
- Extends: [ADR-0010](0010-reporting-workflow-evidence-preservation.md) (upload moves from "stream through the API" to "direct to storage")

## Context

Phase 4 streamed every file through the API. That works, but videos of hundreds of MB tie up API
connections, and a dropped connection restarts the whole file. Phase 5 asks for a reliable upload service:
the mobile app asks the backend for an upload authorization, receives a short-lived signed URL, uploads
**directly to MinIO**, and the backend verifies the result and records the evidence. Permanent storage
credentials must never reach the app. The original file (EXIF included) must stay untouched; thumbnails
and previews are separate objects.

## Decision

### Flow

```
Mobile                         API                          Gateway (nginx)          MinIO
  │ POST …/evidence/{id}/uploads ─▶ upload reference (DB) + presigned PUT URL(s)
  │ ◀──────────────────────────────  (signed with a presign-only identity)
  │ PUT bytes to the URL ───────────────────────────────────▶ presigned only ──────▶ <bucket>-uploads (staging)
  │ POST …/uploads/{uid}/complete ─▶ verify: size, SHA-256, file type, video length
  │                                  server-side copy (pinned to the verified ETag) ─▶ <bucket> (versioned originals)
  │                                  record metadata, audit, schedule thumbnail ─────▶ <bucket>-derived
  │ ◀──────────────────────────────  verified evidence
  │ POST …/submit ─────────────────▶ DRAFT → SUBMITTED (all evidence verified)
```

1. **Authorization** (`POST /reports/{id}/evidence/{eid}/uploads`): creates an `evidence_uploads` row
   (the controlled upload reference: mode, staging key, expiry, status) and returns presigned URLs. Files up
   to the part size (16 MiB) use one PUT; larger files use S3 multipart with one presigned URL per part. A new
   authorization supersedes older ones for the same evidence (the old multipart upload is aborted).
2. **Staging**: devices can only write to a separate `<bucket>-uploads` bucket (`uploads/{evidenceId}/{uploadId}`).
   Nothing a device uploads is evidence until the API has verified it.
3. **Verification** (`POST …/uploads/{uid}/complete`): size equals the declared size; SHA-256 of the stored bytes equals
   the hash the device computed; the first bytes match the declared format (JPEG, PNG, WebP, HEIC/HEIF, MP4/MOV);
   for videos the duration is read from the container header (`mvhd`, ranged reads – no decoding) and must be within
   the category limit even if the device declared less. Failures are recorded (`evidence_uploads.failure_code`),
   audited, and the staged bytes are discarded.
4. **Promotion**: server-side copy from staging into the evidence bucket with `If-Match` on the verified ETag. If the
   client overwrote the staging object after verification, MinIO refuses the copy (412 → `UPLOAD_CHANGED`). The
   S3 version id is stored (`evidence.storage_version_id`) and downloads are pinned to it.
5. **Recording**: `evidence` row → `UPLOADED` with `server_sha256`, `uploaded_at`, `duration_ms`,
   `processing_status`; audit entry; report `updated_at`. The DB CHECK from Phase 4 (`UPLOADED ⇒ server_sha256 = sha256`) still holds.

### Credentials and network

- The **API user** (`MINIO_API_USER`) does server-side work only. A separate **presign user** (`MINIO_PRESIGN_USER`)
  signs the URLs given to devices. Its MinIO policy allows only `PutObject` on the staging buckets and
  `GetObject` on originals/derived – no list, no delete, no write to originals. Even a leaked URL cannot do more than
  its one method on its one key for its short lifetime (15 min upload / 5 min download by default).
- MinIO stays on the internal network. Devices reach it through a **storage gateway** (nginx, published on
  `STORAGE_PUBLIC_URL`, loopback by default). It refuses requests without an `X-Amz-Signature` query, refuses any
  `Authorization` header (so static credentials never work from outside), allows `PUT` only to staging keys and
  `GET` only to original/derived keys, caps request bodies at one part and exposes no listing, console or admin API. The `Host` header is passed through unchanged because it is part of the signature.
  It looks MinIO's address up again every 10 s: with a static nginx upstream the name is resolved once at start, so recreating or restarting MinIO would leave the gateway
  answering 502 (found by the verification run, now covered by `infra:verify`). Signatures stay out of the logs: the access log omits query strings, and the error log is
  set to `crit` because nginx quotes the full request line in upstream errors – diagnose through the access log's status codes.
- The API container holds no MinIO root credentials; `minio-init` (root) creates buckets, lifecycle and users.

### Metadata

`evidence` gains: `original_filename` (sanitised, informational – never part of a storage key), `storage_version_id`,
`duration_ms` (server-measured), `processing_status` (`PENDING → PROCESSING → READY | FAILED`),
`processing_error`. New tables: `evidence_uploads` (every attempt, full history) and `evidence_derivatives`
(thumbnails: key, MIME, size, SHA-256, dimensions, in the derived bucket). Together with the Phase 4 columns this covers: evidence id,
report id, original filename, MIME type, size, SHA-256, upload timestamp, storage reference, duration, processing status.

### Originals and derivatives

The original is never modified, resized or re-encoded. After verification a background step renders a 480 px JPEG
thumbnail (sharp/libvips) **without metadata** (EXIF/GPS are dropped) into `<bucket>-derived`. Photos only: videos and
HEIC get no server-side preview (no ffmpeg / HEVC decoder on the platform yet) and are marked `READY` without a derivative.
Failures set `processing_status = FAILED` and never affect the evidence itself.

### Downloads

`GET …/evidence/{eid}/download-url` returns a presigned GET for the **verified version**, with a server-chosen
`Content-Disposition: attachment; filename="<tracking-code>-<n>.<ext>"` (the extension comes from the verified MIME type), and
`Cache-Control: private, no-store`. Allowed for the reporter and for reviewers/admins of submitted reports (never for other
people's drafts; others get 404). Every issuance is audited (`evidence.download_authorized`, with `asReviewer`). Thumbnails have their own endpoint.

### Reliability

- **Interrupted uploads**: nothing is evidence until `complete` succeeds. Multipart uploads list their stored parts
  (`GET …/uploads/{uid}`), so the app sends only the missing parts, with fresh URLs. The upload reference
  survives for 24 h (`UPLOAD_SESSION_TTL_SECONDS`). The app persists the upload id with the draft, so this also works after a restart.
- **Duplicates**: the same file (SHA-256) cannot be listed twice in a report; completing twice returns the same evidence;
  concurrent completions are serialised by an atomic claim (one verification, others get `UPLOAD_IN_PROGRESS`); an already
  verified evidence cannot be re-uploaded (`EVIDENCE_ALREADY_UPLOADED`).
- **Limits**: 500 MB per file, at most 20 upload attempts per evidence, category rules (1–5 files, video ≤ 60 s for "Yanlış Park").
- **Fallback**: `PUT …/content` (Phase 4) still exists for clients that cannot reach the gateway. It streams into the *staging*
  bucket and runs the same verification.
- **Management**: drafts accept `POST/DELETE …/evidence`, so a refused file can be replaced. The mobile engine reconciles the
  server draft with the local list (by SHA-256) before uploading. Removing evidence or cancelling a draft discards its stored,
  staged and derived objects.
- **Abandoned data**: a lifecycle rule expires staging objects after one day; MinIO also cleans stale multipart uploads
  (its documented default is 24 h – not verified here).

## Consequences

- API connections are no longer held open for large videos; retry cost is one part, not the whole file.
- More moving parts: a gateway, a second MinIO identity, two more buckets. `infra:verify` checks each of them.
- URLs are plain HTTP in local development. **Production needs TLS on the gateway** (presigned URLs and bytes otherwise cross the network unencrypted); see the security notes.
- Content checks are shallow by design: magic bytes and the `mvhd` duration, not a full decode. A hostile but well-formed container can still carry a wrong duration in its tracks.
  Malware scanning and deeper media analysis belong to the future on-prem pipeline (advisory only, [ADR-0005](0005-ai-advisory-human-decision.md)).
- No thumbnails for video or HEIC until a transcoder is added.
- Upload attempts and expired references are kept in the database (history); a retention job is a later task.
- The mobile app copies each multipart part into a temporary file before sending it (so the native uploader can stream it); one part (≤ 16 MiB) is held in memory while doing so.
