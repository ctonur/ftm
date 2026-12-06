# Evidence architecture

Review date: 2026-12-02. Decisions: [ADR-0010](../adr/0010-reporting-workflow-evidence-preservation.md) (original preservation),
[ADR-0011](../adr/0011-direct-media-upload-signed-urls.md) (direct upload), [ADR-0014](../adr/0014-media-processing-and-storage-integrity.md) (processing worker, WORM, encryption evaluation).
Companion documents: [upload-security](upload-security.md), [media-processing](media-processing.md), [gps-and-time](../location/gps-and-time.md).

## 1. Storage layout

| Bucket (default names) | Holds | Written by | Versioned | Notes |
|---|---|---|---|---|
| `tg-evidence` | **verified originals**, `reports/{reportId}/evidence/{evidenceId}` | API only (server-side copy from staging) | **yes** | private; the object key contains only server-generated ids |
| `tg-evidence-uploads` | staging: `uploads/{evidenceId}/{uploadId}` | devices, through the gateway with presigned PUTs | no | lifecycle: objects expire after 1 day; nothing here is evidence |
| `tg-evidence-derived` | thumbnails, `reports/{reportId}/evidence/{evidenceId}/thumbnail.jpg` | API (processing step) | no | **separate from originals by design**; metadata stripped |
| `*-test`, `*-test-uploads`, `*-test-derived` | integration tests | tests | as above | never used by the application |

## 2. What is stored per evidence item

| Requirement | Where | State |
|---|---|---|
| Evidence id, report id | `evidence.id` (UUIDv7), `evidence.report_id` | **PASS** |
| Original filename | `original_filename` (sanitised: no path, no control characters, ≤ 200 chars; informational, **never** part of a storage key) | **PASS** |
| MIME type | `mime_type` (declared, then **verified against the file's first bytes**) | **PASS** |
| File size | `size_bytes` (declared = stored, checked) | **PASS** |
| SHA-256 | `sha256` (device) and `server_sha256` (computed by the API from the stored bytes); DB CHECK `UPLOADED ⇒ equal` | **PASS** |
| Upload timestamp | `uploaded_at` (server clock), `evidence_uploads.completed_at` | **PASS** |
| Device capture time and its UTC offset | `captured_at`, `captured_utc_offset_min` (device clock — untrusted) | **PASS** |
| Storage reference | `storage_key` + `storage_version_id` (S3 version of the verified object; downloads are pinned to it) | **PASS** (6 pre-Phase-5 rows lack the version id, §6) |
| Video: duration, resolution, frame rate | `duration_ms`, `width`, `height`, `fps` — read by the **server** from the MP4/MOV headers (`mvhd`, `tkhd` incl. rotation, `stts`); photos: `width`/`height` after decoding (EXIF orientation applied) | **PASS** (unit + integration tests; HEIC photos stay `NULL`) |
| Processing status | `processing_status` `PENDING → PROCESSING → READY \| FAILED`, `processing_error` | **PASS** |
| Upload attempts | `evidence_uploads` (mode, status, failure code, expiry, claim) — full history | **PASS** |
| Derived files | `evidence_derivatives` (key, MIME, size, SHA-256, dimensions) | **PASS** |

## 3. Original file preservation

* The bytes are streamed from the device to the staging bucket, hashed **as stored**, and copied *server-side* to `tg-evidence` — never decoded, resized, re-encoded or stripped on that path.
  Tested byte-for-byte (SHA-256 of the stored object equals the device's; EXIF/GPS still present; also after thumbnailing).
* **Original and derived are separate objects in separate buckets**; processing writes only to `tg-evidence-derived`. Thumbnails are re-encoded JPEGs **without** EXIF/GPS, so previews cannot leak the location.
* The API's MinIO policy has no `s3:DeleteObjectVersion` and no `s3:BypassGovernanceRetention` (read from the live policy): it can add a delete marker, but it cannot destroy a stored version.
* The database refuses to change a verified item's hashes, key, version, size, type or owner, and to delete verified evidence of a submitted report ([schema-review](../database/schema-review.md) D8).
* Limitation (documented, ADR-0010): **iOS re-encodes PNG** images selected from the gallery (native picker behaviour); JPEG, HEIC, WebP and video arrive unchanged. The server still guarantees *stored = sent*.

## 4. What the SHA-256 proves — and what it does not

| Claim | Supported? |
|---|---|
| The bytes the server holds are exactly the bytes the device hashed | **Yes** — that is the verification |
| The bytes have not changed since the server received them | **Yes, as long as storage integrity holds** — versioning, immutability triggers, restricted policies, backups with their own checksums; stronger with Object Lock (§5) |
| The image/video was really captured by this device at that place and time | **No.** The hash is computed *on the device, by the app*: a modified app, a rooted/jailbroken device, or any script can hash a fabricated or edited file and submit it. The chain of custody **starts at the device** |
| The file is a photo of a real scene (not a screenshot, a re-photographed screen, generated or edited content) | **No** |
| EXIF date, EXIF/device GPS and the reported coordinates are truthful | **No.** They are ordinary, editable metadata and device-reported values; they are stored **as reported** and labelled `source` / `mockProvider`, never "verified" |
| The report is true, or an authority will accept it | **No.** `approved_for_review` is an internal pre-review state; a human reviewer decides ([ADR-0005](../adr/0005-ai-advisory-human-decision.md)) |

**Therefore the platform's wording and design:** hashes are called *integrity* values, never *authenticity*. Nothing in the API or the apps says "verified location", "authentic" or "tamper-proof" (a test asserts that no field name
in the location object claims verification). For stronger provenance the options are *platform attestation* (Play Integrity / App Attest — proves a genuine app on a genuine device, still not the scene), *trusted capture
only* (in-app camera, gallery disabled for evidence), *cryptographic content provenance* (C2PA) when devices support it, *independent corroboration* (several reports of the same event, reviewer judgement), and
*RFC 3161 time-stamping of the hash at receipt* (proves the server held this hash at that time). None of these is implemented; each is a product decision with privacy and usability costs.

## 5. Storage-integrity options evaluated

Experiments run on the project's MinIO (Chainguard build) on 2026-12-02; results in the right column are what was *observed*, not what the documentation promises.

| Option | Observed | Decision |
|---|---|---|
| **Bucket versioning** | enabled on `tg-evidence` (`infra:verify`); the application never overwrites keys; re-upload after failure creates new staging objects only | **in place** |
| **Object Lock (WORM)** | **cannot be enabled on an existing bucket** — `mc retention set --default GOVERNANCE 1d tg-evidence` → *"Object Lock configuration cannot be enabled on existing buckets"*. A **new** bucket created `--with-lock` accepts a default retention (GOVERNANCE 1 day was configured and reported by `mc retention info`). The check that a locked *version* cannot be deleted without the bypass flag was prepared but **not completed** (the clean-up step of that experiment was blocked by the environment's safety check, and was not retried by another route) | **NOT VERIFIED** (deletion refusal) · **recommended** as a planned migration: new bucket `tg-evidence-vault` with Object Lock + default retention; the promote step copies into it; existing originals are copied once and re-hashed. Governance mode first (a privileged break-glass exists), Compliance mode only after the legal decision, because **locked evidence cannot be erased on request until its retention ends** — this conflicts with data-subject erasure and must be reconciled by the data controller (privacy-review) |
| **Encryption at rest** | `mc encrypt set sse-s3 tg-evidence-test` → *"Server side encryption specified but KMS is not configured"*: MinIO SSE needs a KMS (KES/Vault or a static key for development). Nothing is encrypted by the application | **NOT enabled — WARNING.** Production: encrypted volume (LUKS / encrypted PV) **and** MinIO SSE-S3 with KES backed by Vault/HSM; keys in the organisation's secret store, rotation procedure documented; backups are already encrypted separately ([backup-restore](../database/backup-restore.md)) |
| **Access policies** | API user: object get/put/delete (no `DeleteObjectVersion`, no bypass, no bucket administration); presign user: `PutObject` on staging, `GetObject(+Version)` on originals/derived, nothing else; root only in the init job; the API container holds no root credentials (all checked by `infra:verify`) | **in place** |
| **Evidence access audit** | every download-URL issuance (original and thumbnail) is audited with actor, role context (`asReviewer`) and report/evidence ids — **never the URL**; uploads, rejections, integrity failures, removals are audited too | **in place** — what is *not* audited: the moment the URL is *used* (MinIO server access logs would be needed) → **WARNING** |
| **Replication / second copy** | none | **WARNING**: a second site or bucket replication is part of any real disaster-recovery plan |

## 6. Procedures

**Backfilling `storage_version_id`** (rows verified before Phase 5): list the object's versions (`mc ls --versions`) — for an object that was written once there is exactly one — and run, as the owner role,
`UPDATE evidence SET storage_version_id = '<version>' WHERE id = '<id>' AND storage_version_id IS NULL;`. The guard allows a NULL to be filled once; replacing an existing value is refused. Not yet run (the six rows are development test data).

**Removing evidence of a draft** discards the staged bytes, the stored original (delete marker; versions remain), the thumbnail and the attempt rows. **Submitted evidence is never removed by the API.**

## 7. Findings summary

| # | Finding | Class |
|---|---|---|
| E1 | Original preserved byte-identical, EXIF intact, derivatives separate and metadata-free | **PASS** |
| E2 | Server computes the hash of the stored bytes and rejects any mismatch; DB enforces it | **PASS** |
| E3 | The hash proves integrity since receipt, **not authenticity**; stated in the design and docs | **PASS** (documented) |
| E4 | Video duration/resolution/fps and photo dimensions are measured by the server | **PASS** |
| E5 | Object Lock needs a new bucket and a migration; erasure vs. retention needs a legal decision | **WARNING** |
| E6 | WORM deletion refusal could not be completed in this review | **NOT VERIFIED** |
| E7 | No encryption at rest at the object level (needs KMS) | **WARNING** |
| E8 | Download *use* is not audited; no replication | **WARNING** |
| E9 | 6 legacy rows without version id | **WARNING** |
| E10 | iOS re-encodes PNG from the gallery | **WARNING** (known, documented) |
