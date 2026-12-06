# Media processing

Review date: 2026-12-02 · Decision record: [ADR-0014](../adr/0014-media-processing-and-storage-integrity.md) · Code: `services/api/src/modules/evidence/` (`evidence-verifier.service.ts`, `thumbnail.service.ts`, `mp4-duration.ts`, `media-inspection.ts`).

## 1. What runs today

| Step | Where | Trigger | Output |
|---|---|---|---|
| **Verification** (size, SHA-256, magic bytes, video length, video resolution/fps) | in the request that completes an upload (`POST …/complete`) | synchronous | evidence becomes `UPLOADED` with server-measured `duration_ms`, `width`, `height`, `fps` — or is rejected |
| **Thumbnail** (480 px JPEG, metadata stripped; also records the photo's displayed width/height with EXIF orientation applied) | in-process job started after the response | after verification | object in `tg-evidence-derived`, `evidence_derivatives` row, `processing_status = READY` |
| **No preview** for videos and HEIC (no ffmpeg / HEVC decoder in the image) | – | – | `processing_status = READY`, `thumbnailAvailable: false` |
| **Recovery sweep** | in-process timer (`MEDIA_SWEEP_INTERVAL_MS`, default 60 s; first run 5 s after start) | evidence `UPLOADED` with `PENDING/PROCESSING` older than 5 min | job re-queued; counter `tg_thumbnail_jobs_total{result="recovered"}` |

`processing_status` in PostgreSQL **is the queue**: nothing is held only in memory. If the API dies while processing, the row stays `PROCESSING` and the sweep re-queues it (tested: an "interrupted" job is rebuilt, a fresh one is left alone).
The original is never an input to anything that writes to its own bucket.

Failure behaviour: a failed job sets `FAILED` + `processing_error = thumbnail_failed` and never touches the evidence; `FAILED` is **not** retried automatically (it would loop on a corrupt file).

## 2. Metadata extraction (what, how, how far it can be trusted)

| Property | Source | Caveat |
|---|---|---|
| duration | MP4/MOV `mvhd` | a header claim; not cross-checked with the media tracks |
| video width/height | `tkhd` of the first `vide` track, track **rotation matrix applied** (phones record landscape + rotation) | `NULL` without a video track |
| video fps | `stts` sample table of the video track (average = samples ÷ seconds) | variable-frame-rate files give the average |
| photo width/height | decoded header (sharp), EXIF orientation 5–8 swaps axes | `NULL` for HEIC and until the job ran |
| file size, MIME, SHA-256, upload time | the bytes as stored / server clock | – |

Parsing uses **small ranged reads** of the staged object (box headers, then the `moov` box) — no decoding, no temporary files, no ffmpeg; `moov` at the end of the file (typical for phone recordings) works. Errors → `EVIDENCE_UNREADABLE`, never a guess.

## 3. Evaluation: a separate Media Processing Worker

Question from the review: should processing move to its own container? Options:

| | A. In-process (today) + DB-backed sweep | B. Worker container, **same codebase and image**, own entry point, DB as queue | C. Separate media microservice |
|---|---|---|---|
| Isolation of CPU/memory spikes (large images, future video) | none: shares the API's 1 GiB limit | **own limits**, API unaffected | own limits |
| Crash isolation (decoder bug in native code) | a crash restarts the API | only the worker restarts | only the service restarts |
| Operational cost | none | one more container, same image/CI/config | new repo, API contract, auth between services, versioning |
| Fits ClamAV / ffmpeg later | poorly (heavy tooling inside the API image) | **well** (heavier image only for the worker) | well |
| Transactional consistency with the evidence row | trivial | trivial (same DB) | needs an API/queue contract |
| Duplicated code/schema | none | none | likely |

**Decision (ADR-0014):** *not now.* Keep **A**, now made durable (sweep) and observable (metrics); there is no measured problem (thumbnails of ≤ 60 MB photos take well under a second, the container stays far below its limit).
**Do not build C** — nothing justifies a new service boundary. Move to **B** when **any** trigger occurs: ClamAV scanning is required; video transcoding/thumbnails (ffmpeg) are required; processing p95 or memory
pressure shows in API latency/OOM; the AI service needs derived images; poison-pill files appear (below).

### Design of B (so the move is mechanical)

* `dist/worker.js` boots a Nest *application context* (no HTTP), polls `evidence` with `SELECT … FOR UPDATE SKIP LOCKED` on `processing_status IN (PENDING, PROCESSING stale)`, runs the same `ThumbnailService.process`, exports metrics on its own internal port. Compose/Kubernetes: same image, `command` differs, `mem_limit`/`cpus` of its own, **no outbound network**, no ingress.
* Add `processing_attempts`, `processing_next_at` (back-off) and a terminal `FAILED` after N attempts — this is the **poison-pill** protection today's sweep lacks: a file that crashes the process natively (sharp/libvips fault) would be re-queued after every restart. *Risk accepted for now (WARNING):* decoding is bounded (`limitInputPixels` 100 MP, 60 MB input, `failOn: error`) and no crash was observed.
* API switch: `MEDIA_PROCESSING_MODE=inline|worker` (inline schedules as today; worker only leaves rows `PENDING`).
* Dead letter = `FAILED` + `processing_error`, visible to reviewers; a manual "reprocess" resets the row.

### Optional ClamAV scanning (evaluated, **not implemented**)

* Mechanism: a `clamd` container (`clamav/clamav`), the worker streams the **staged** object to `INSTREAM` before promotion; `scan_status` (`PENDING|CLEAN|INFECTED|ERROR`) on the evidence; infected → rejected, object discarded, audited; policy for scanner outage = **fail closed** (upload stays `UPLOADING/verifying`, retried), never silently skip.
* Obstacles found: the signature database is downloaded from the internet, but the stack's networks are isolated on purpose (needs an internal mirror or a controlled egress for `freshclam`); `clamd` needs ≈ 1–2 GB RAM; scan time adds to the "complete" latency (do it in the worker, make `complete` asynchronous when scanning is on).
* **NOT VERIFIED** — no `clamd` was run here.

## 4. Derived-file management rules

Keys are deterministic (`reports/{reportId}/evidence/{evidenceId}/thumbnail.jpg`) and writes are idempotent upserts, so re-running a job is safe. Derivatives are removed with their evidence (draft removal, cancellation).
A new derivative kind (preview video, AI input image) = one enum value + one deterministic key + the same table; nothing about originals changes.

## 5. Findings

| # | Finding | Class |
|---|---|---|
| M1 | Processing is durable (DB queue + sweep), idempotent, observable | **PASS** |
| M2 | Original never modified; derivatives separate and metadata-free | **PASS** |
| M3 | No poison-pill protection (attempt counter) for crashing files | **WARNING** |
| M4 | Processing shares the API process | **WARNING** (decision: acceptable until a trigger) |
| M5 | No video/HEIC previews | **WARNING** |
| M6 | ClamAV not implemented; no malware scanning | **WARNING** (U1) / **NOT VERIFIED** (design) |
| M7 | Behaviour with very large images/videos near the limits | **NOT VERIFIED** |
