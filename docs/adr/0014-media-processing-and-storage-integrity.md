# ADR-0014: Media processing location and storage-integrity options

- Status: Accepted (decisions) / Proposed (WORM migration)
- Date: 2026-12-02
- Extends: [ADR-0011](0011-direct-media-upload-signed-urls.md)

## Decisions

1. **Processing stays in the API process for now, made durable and measurable.** `processing_status` in PostgreSQL is the queue; a sweep re-queues interrupted jobs; metrics count outcomes. A separate worker container (same codebase and image, DB as queue) is the designed next step with explicit triggers
   (ClamAV, ffmpeg, measured pressure, poison pills); **no separate media microservice** — nothing justifies a service boundary. Full comparison: [media-processing](../media/media-processing.md).
2. **The server measures media properties itself** (duration, resolution incl. rotation, frame rate from MP4/MOV headers; photo size from the decoded header with EXIF orientation); device-declared values are only used as input checks. No ffmpeg or native tools are added for this.
3. **SHA-256 is described as an integrity value only.** It does not prove authenticity or the truth of the content; EXIF/GPS/device clocks are stored as reported ([evidence-architecture](../media/evidence-architecture.md) §4).
4. **Storage integrity — evaluated on the real MinIO:** versioning stays; the API user has no `DeleteObjectVersion`/bypass rights; Object Lock **cannot be enabled on an existing bucket**, so WORM means a new `-vault` bucket plus a one-time copy (proposed, needs the legal decision on retention vs. erasure; governance mode first);
   encryption at rest needs a KMS (observed: MinIO refuses SSE without one) — production needs an encrypted volume plus SSE-S3 with KES/Vault. Neither is enabled in the local MVP.

## Consequences

* Until the vault bucket exists, the strongest protection of originals is: separate write path (API only), ETag-pinned promotion, versioning, restricted policies, immutability triggers on the metadata, encrypted backups with per-file checksums.
* The deletion-refusal behaviour of Object Lock was not demonstrated in this review (the experiment's clean-up was blocked by the environment's safety check and not retried by another route) — **NOT VERIFIED** and a prerequisite of the migration.
* No malware scanning exists; reviewers must treat downloaded originals as untrusted files.
