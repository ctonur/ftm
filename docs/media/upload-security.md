# Upload security

Review date: 2026-12-02 · Flow and rationale: [ADR-0011](../adr/0011-direct-media-upload-signed-urls.md) · Tests: `media-upload.int-spec`, `signed-url-expiry.int-spec`, `security.int-spec`, `rate-limit.int-spec`, `evidence-metadata.int-spec`, `media-inspection.spec`, mobile `report-submission.test`, `infra:verify` (gateway/MinIO checks), `npm run e2e:report`.

## 1. The path a file takes

```
device ── POST …/uploads (JWT) ───────────────▶ API: ownership + draft + limits checked, upload reference stored, URL signed (presign identity)
device ── PUT bytes (signed URL, no token) ───▶ storage gateway (nginx): signature present? method/path allowed? body ≤ part size? ─▶ MinIO: staging bucket
device ── POST …/complete (JWT) ──────────────▶ API: size · SHA-256 · magic bytes · video length · ETag-pinned server-side copy ─▶ evidence bucket
```

Nothing a device writes is evidence until the API has verified it. The device never holds a storage credential, only a URL that is valid for one object, one method and 15 minutes.

## 2. Controls by threat (OWASP API / file-upload cheat sheet)

| Threat | Control | Evidence |
|---|---|---|
| Storage credentials leaking from the app | none exist in the app; URLs are signed by a **presign-only identity** that can only `PUT` staging and `GET` originals/derived | `infra:verify` (presign user cannot write originals, list, delete, create buckets); test: no secret in any response/URL |
| Presigned URL stolen or replayed | 15 min upload / 5 min download TTL (enforced by MinIO); one object + one method; staging only, so a replay can at worst re-upload the same staging object before verification; the gateway logs no query strings | `signed-url-expiry.int-spec` (expired upload/part/download URLs → 403, fresh URL works) |
| Using a URL for something else | gateway: PUT only on `uploads/…` keys, GET only on original/derived keys, no listing, no POST/DELETE, no admin/console; a download URL cannot write, an upload URL cannot read | `media-upload.int-spec` gateway tests, `infra:verify` |
| Static credentials used from outside | the gateway **refuses any `Authorization` header** (even valid API credentials) and any request without `X-Amz-Signature` | test with real API credentials → refused |
| Overwriting evidence after it was verified | verified bytes live in a bucket the device cannot write; the copy from staging is pinned to the verified **ETag** (a changed staging object makes MinIO refuse the copy: `UPLOAD_CHANGED`); the DB forbids changing a verified item's fingerprint | integration + `database-hardening.int-spec` |
| Declared type ≠ real content (executable/HTML named `.jpg`) | magic-byte check against the declared type (JPEG, PNG, WebP, HEIC/HEIF, MP4/MOV; AVIF and others rejected); a photo declared as video and vice versa rejected | `EVIDENCE_TYPE_MISMATCH` tests, unit tests for the detector (one bug found and fixed: AVIF with a `mif1` compatible brand was taken for HEIF) |
| Oversized files | declared size ≤ 500 MB (DTO + DB CHECK); the gateway caps request bodies at one part (17 MB); stored size must equal the declared size; wrong part sizes rejected | tests for 400/413/422 paths |
| Hash tampering / corrupted transfer | server hashes the **stored** bytes; mismatch → rejected, staged bytes discarded, `evidence.integrity_failed` audited | tampered-bytes test, e2e |
| Video longer than allowed (device lies) | duration read from the container by the server; above the category limit (+0.5 s tolerance) → `EVIDENCE_DURATION_EXCEEDED` | test: container says 95 s, device declared 30 s |
| Interrupted / abandoned uploads fill the storage | staging objects expire after 1 day (lifecycle); upload references expire (24 h) and are aborted on supersede/cancel; ≤ 20 attempts per evidence (`429`) | tests; `infra:verify` lifecycle rule |
| Duplicates and double submission | unique `(report_id, sha256)`; `complete` is idempotent and serialised by an atomic claim; re-upload of verified evidence → 409; `Idempotency-Key` on create | concurrent-completion test (5 in parallel → one verification) |
| IDOR on evidence/uploads | every object operation resolves the report through its **owner/visibility rules** and the evidence **inside that report**; other users get 404 | 15-operation IDOR matrix + cross-report id test |
| Unauthorised download | download URLs only for the reporter or reviewers of **submitted** reports, version-pinned, `attachment`, `no-store`, audited | `security.int-spec` |
| Path traversal / injection through file names | original names are sanitised and stored as data only; object keys contain only generated ids; download names come from the tracking code and the **verified** type | unit + integration tests |
| Abuse of the API endpoints | rate limits (per IP before authentication, per user, stricter "write" budget on authorization/complete/download-url); JSON body limit 100 kB | `rate-limit.int-spec` |
| Metadata leakage through previews | thumbnails carry no EXIF/GPS; originals keep metadata but are only reachable by authorised users | tests (thumbnail has no `exif`) |
| Interception on the network | **plain HTTP in local development** — signed URLs and bytes are readable on the network. TLS at the gateway/ingress is mandatory for any shared deployment | **WARNING** (documented) |

## 3. Gaps — stated plainly

| # | Gap | Class |
|---|---|---|
| U1 | **No malware scanning.** Files are only type-checked by their first bytes; a valid JPEG with appended payload or a polyglot passes. Reviewers download originals — treat them as untrusted (do not open in privileged tools) | **WARNING** — ClamAV design in [media-processing](media-processing.md) |
| U2 | Magic-byte detection is shallow: it does not decode the whole file; a truncated or malformed media file can pass (only photos that must be decoded for thumbnails and MP4 headers are parsed) | **WARNING** |
| U3 | TLS is absent locally; certificates, HSTS preload and pinning belong to the deployment | **WARNING** |
| U4 | Presigned URLs are bearer credentials for their lifetime; a leaked URL can write that one staging object (not evidence) or read that one object version for ≤ 5 minutes | **WARNING** (accepted; mitigated by TTLs and auditing issuance) |
| U5 | The gateway's own rate limiting is absent (nginx `limit_req`/`limit_conn` could cap upload bandwidth per IP) | **WARNING** |
| U6 | Real mobile devices were not used: native `File.upload`, camera and picker are covered by mocks and source review, not by device tests | **NOT VERIFIED** |
| U7 | Largest files exercised: 33 MiB (integration) and 17 MiB (end to end); the 500 MB limit and the 10 000-part S3 limit were not exercised | **NOT VERIFIED** |
